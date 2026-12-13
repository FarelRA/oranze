import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// A stand-in Camoufox browser: pages emit canned responses (from
// FAKE_ROUTES_JSON) on goto/type, cookies come from FAKE_COOKIES_JSON, and
// listInstalled reads FAKE_INSTALLED_JSON. Kept free of backticks and
// template placeholders so it can live inside this template literal.
const FAKE_BROWSER = `
const routes=()=>{try{return JSON.parse(process.env.FAKE_ROUTES_JSON||'[]')}catch{return[]}};
const cookieList=()=>{try{return JSON.parse(process.env.FAKE_COOKIES_JSON||'[]')}catch{return[]}};
class FakeResponse{
  constructor(url,json,postData){this._url=url;this._json=json;this._post=postData||'';}
  url(){return this._url;}
  async json(){ if(this._json&&this._json.__throw) throw new Error('unreadable body'); return this._json; }
  request(){ const self=this; return {postData:()=>self._post}; }
}
class FakeButton{
  constructor(spec,page){
    this.textContent=spec.text??'';
    this._aria=spec.ariaLabel;
    this.disabled=!!spec.disabled;
    this._actionType=spec.actionType;
    this.page=page;
    const self=this;
    this.parentElement={querySelector:(sel)=>sel==='input'?{get value(){return String(self.page._qty??1);}}:null};
  }
  getAttribute(n){return n==='aria-label'?this._aria??null:null;}
  click(){
    if(this._aria==='Increase') this.page._qty=(this.page._qty??1)+1;
    if(/checkout/i.test(this.textContent)) this.page._url='https://shopee.co.id/checkout';
    if(this._actionType!==undefined) this.page.emitUpdate(this._actionType);
    else this.page.emitRoutes();
  }
}
const fakeButtons=(page)=>{
  try{ return JSON.parse(process.env.FAKE_BUTTONS_JSON||'[]').map((b)=>new FakeButton(b,page)); }catch{ return []; }
};
class FakePage{
  constructor(ctx){this.ctx=ctx;this._closed=false;this._url='about:blank';this.listeners={};this.waiters=[];this._typed='';}
  isClosed(){return this._closed}
  async close(){this._closed=true; this.ctx._pages=this.ctx._pages.filter((p)=>p!==this);}
  context(){return this.ctx}
  url(){return this._url}
  _deliver(resp){
    for(const f of this.listeners.response??[]) f(resp);
    for(const w of [...this.waiters]){
      Promise.resolve().then(()=>w.pred(resp)).then((ok)=>{
        if(ok){ this.waiters=this.waiters.filter((x)=>x!==w); w.resolve(resp); }
      }).catch(()=>{});
    }
  }
  emitRoutes(){
    for(const r of routes()){
      if(r.url.includes('cart/update')) continue;
      if(!this._url.includes(r.page??'')) continue;
      const list=r.responses??[r];
      for(const item of list){
        const resp=new FakeResponse(item.url.split('{query}').join(encodeURIComponent(this._typed)),item.json,item.postData??'');
        queueMicrotask(()=>this._deliver(resp));
      }
    }
  }
  emitUpdate(actionType){
    for(const r of routes()){
      if(!r.url.includes('cart/update')) continue;
      if(!(r.postData??'').includes('"action_type":'+actionType)) continue;
      const resp=new FakeResponse(r.url,r.json,r.postData??'');
      queueMicrotask(()=>this._deliver(resp));
    }
  }
  async goto(url){
    this._url=url;
    if(process.env.FAKE_GOTO_FAIL) throw new Error('net::ERR_FAILED (fake goto failure)');
    this.emitRoutes();
    return null;
  }
  async waitForResponse(pred,opts){
    const timeout=opts?.timeout??30000;
    return new Promise((resolve,reject)=>{
      const w={pred,resolve}; this.waiters.push(w);
      setTimeout(()=>{ this.waiters=this.waiters.filter((x)=>x!==w); reject(new Error('Timeout '+timeout+'ms exceeded')); },timeout);
    });
  }
  on(ev,fn){ (this.listeners[ev]??=[]).push(fn); }
  off(ev,fn){ this.listeners[ev]=(this.listeners[ev]??[]).filter((f)=>f!==fn); }
  mouse={move:async()=>{},wheel:async()=>{}};
  keyboard={type:async(text)=>{this._typed+=text; this.emitRoutes();}};
  async focus(){}
  async waitForSelector(){return {};}
  async waitForTimeout(){}
  async bringToFront(){}
  _withDoc(fn,arg){
    const prev=globalThis.document;
    const page=this;
    const buttons=fakeButtons(this);
    const checkbox={disabled:false,click(){page.emitUpdate(4);}};
    const row={
      querySelector:(sel)=>sel.includes('checkbox')?checkbox:null,
      querySelectorAll:(sel)=>sel==='button'?buttons:sel.includes('checkbox')?[checkbox]:[],
    };
    const anchor={getAttribute:(n)=>n==='href'?'https://shopee.co.id/x-i.222.111':null,parentElement:row};
    globalThis.document={body:row,querySelectorAll:(sel)=>sel==='button'?buttons:sel==='a'?[anchor]:[]};
    try{ return fn(arg); } finally { globalThis.document=prev; }
  }
  async evaluate(fn,arg){ return this._withDoc(fn,arg); }
  async waitForFunction(fn,arg){ const r=this._withDoc(fn,arg); if(!r) throw new Error('Timeout waiting for function'); return {}; }
}
class FakeContext{
  constructor(){this._pages=[];}
  on(){return this;}
  pages(){return this._pages;}
  async cookies(){return cookieList();}
  async newPage(){const p=new FakePage(this); this._pages.push(p); return p;}
  async close(){for(const p of this._pages)p._closed=true; this._pages=[];}
}
export const Camoufox=async()=>{process.env.FAKE_INSTALLED_JSON=JSON.stringify([{version:{version:'158.0.1',build:'beta.41'},path:'/fake/camoufox',isActive:true}]);return new FakeContext();};
export const listInstalled=()=>{try{return JSON.parse(process.env.FAKE_INSTALLED_JSON||'[]')}catch{return[]}};
`;
const fakeUrl = 'data:text/javascript,' + encodeURIComponent(FAKE_BROWSER);
const hooks =
  'const stub=' +
  JSON.stringify(fakeUrl) +
  ";export const resolve=(s,c,n)=>s==='camoufox'?{url:stub,shortCircuit:true}:n(s,c);";
export const useStub =
  'data:text/javascript,' +
  encodeURIComponent(
    "import { register } from 'node:module';register('data:text/javascript,'+encodeURIComponent(" +
      JSON.stringify(hooks) +
      '));',
  );

interface JsonRpcResponse {
  result?: any;
  error?: { message?: string };
}

export class McpClient {
  proc: ChildProcess;
  home: string;
  stderr = '';
  responses = new Map<number, JsonRpcResponse>();
  waiters = new Map<number, { resolve: (r: JsonRpcResponse) => void }>();
  buffer = '';
  nextId = 1;

  constructor(envExtra: Record<string, string> = {}) {
    this.home = mkdtempSync(path.join(os.tmpdir(), 'shopee-e2e-'));
    this.proc = spawn(process.execPath, ['--import', 'tsx', '--import', useStub, 'src/index.ts'], {
      cwd: ROOT,
      env: {
        ...process.env,
        HOME: this.home,
        NODE_OPTIONS: `--import ${useStub}`,
        ORANZE_PROFILE_DIR: path.join(this.home, 'profile'),
        ...envExtra,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stderr?.on('data', (d: Buffer) => (this.stderr += d.toString()));
    this.proc.stdout?.setEncoding('utf8');
    this.proc.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        if (!line.trim()) continue;
        let msg: JsonRpcResponse & { id?: number };
        try {
          msg = JSON.parse(line) as typeof msg;
        } catch {
          continue;
        }
        if (msg.id !== undefined) {
          this.responses.set(msg.id, msg);
          this.waiters.get(msg.id)?.resolve(msg);
          this.waiters.delete(msg.id);
        }
      }
    });
  }

  call(method: string, params?: unknown, timeoutMs = 60000): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const promise = new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      this.waiters.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
      });
    });
    const req: Record<string, unknown> = { jsonrpc: '2.0', id, method };
    if (params !== undefined) req.params = params;
    this.proc.stdin?.write(JSON.stringify(req) + '\n');
    return promise;
  }

  async init(): Promise<void> {
    await this.call('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'e2e', version: '0' },
    });
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  }

  async toolsCall(name: string, arguments_: Record<string, unknown> = {}): Promise<any> {
    const res = await this.call('tools/call', { name, arguments: arguments_ });
    assert.ok(res.result, `tool ${name} returned RPC error: ${JSON.stringify(res.error)}`);
    return res.result;
  }

  async close(): Promise<void> {
    this.proc.stdin?.end();
    await Promise.race([once(this.proc, 'exit'), new Promise((r) => setTimeout(r, 5000))]).catch(
      () => {},
    );
    this.proc.kill('SIGKILL');
    rmSync(this.home, { recursive: true, force: true });
  }
}

export function pingDaemon(home: string): Promise<number | null> {
  const sockPath = path.join(home, '.oranze', 'daemon.sock');
  return new Promise((resolve) => {
    const s = net.createConnection(sockPath);
    let buf = '';
    const done = (v: number | null) => {
      s.destroy();
      resolve(v);
    };
    s.once('connect', () => s.write(JSON.stringify({ id: 1, method: 'ping' }) + '\n'));
    s.on('data', (d: Buffer) => {
      buf += d.toString();
      const line = buf.split('\n')[0];
      try {
        done((JSON.parse(line) as { result?: { pid?: number } }).result?.pid ?? null);
      } catch {
        done(null);
      }
    });
    s.once('error', () => done(null));
    s.setTimeout(2000, () => done(null));
  });
}

export async function waitFor(fn: () => Promise<boolean>, what: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail(`timed out waiting for ${what}`);
}

export function runCli(
  args: string[],
  envExtra: Record<string, string>,
  stdinText?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['build/cli.js', ...args], {
      cwd: ROOT,
      env: { ...process.env, ...envExtra },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
    proc.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('error', reject);
    proc.on('exit', (code) => resolve({ code, stdout, stderr }));
    if (stdinText !== undefined) proc.stdin?.end(stdinText);
  });
}

const itemBasic = {
  itemid: 111,
  shopid: 222,
  name: 'Mouse Wireless',
  price: 30492000000,
  price_min: 30492000000,
  price_max: 30492000000,
  price_before_discount: 48800000000,
  currency: 'IDR',
  stock: 10,
  sold: 1200,
  historical_sold: 1500,
  discount: 38,
  item_rating: { rating_star: 4.87, rating_count: [1, 2, 3, 4, 1234] },
  shop_location: 'Jakarta',
  is_official_shop: true,
};
const pdpJson = {
  data: {
    item: {
      item_id: 111,
      shop_id: 222,
      title: 'Mouse Wireless',
      models: [
        { model_id: 1, name: 'Black', price: 30492000000, price_before_discount: 48800000000, has_stock: true, extinfo: { tier_index: [0] } },
        { model_id: 2, name: 'White', price: 40000000000, price_before_discount: 40000000000, has_stock: false, extinfo: { tier_index: [1] } },
        { model_id: 3, name: 'Grey', price: 35000000000, has_stock: true, extinfo: { tier_index: [2], is_pre_order: true } },
      ],
      tier_variations: [{ name: 'Colour', options: ['Black', 'White', 'Grey'] }],
      brand: 'Logi',
      condition: 1,
      currency: 'IDR',
      item_rating: { rating_star: 4.87, rating_count: [1, 2, 3, 4, 1234] },
      shop_location: 'Jakarta',
      categories: [{ display_name: 'Komputer' }],
      description: 'A nice mouse. '.repeat(40),
      stock: 120,
      historical_sold: 1500,
      is_free_shipping: true,
    },
    product_price: {
      price: { single_value: 30492000000, range_min: -1, range_max: -1 },
      price_before_discount: { single_value: 48800000000, range_min: -1, range_max: -1 },
      final_price_info: {
        final_price_vouchers: { shop_voucher: { voucher_code: 'SVC1', voucher_discount: 1000000000 } },
      },
    },
    product_review: {
      total_rating_count: 1234,
      cmt_count: 100,
      sold_count_display: '1,2rb',
      liked: false,
    },
    product_attributes: { attrs: [{ name: 'Material', value: 'ABS', id: 5 }] },
    product_shipping: {
      free_shipping: { has_fss: true, min_spend: { single_value: 15000000000, range_min: -1, range_max: -1 } },
      shipping_fee_info: {
        ship_from_location: 'Jakarta',
        price: { single_value: 900000000, range_min: -1, range_max: -1 },
      },
      ungrouped_channel_infos: [
        { name: 'Reguler', channel_delivery_info: { edt_text: 'Guaranteed by tomorrow' } },
      ],
    },
    shop_detailed: {
      shopid: 222,
      name: 'Logi Official',
      rating_star: 4.9,
      item_count: 50,
      follower_count: 1000,
      response_rate: 99,
      response_time: 60,
      is_official_shop: true,
    },
  },
};
const hex = (s: string) => Buffer.from(s).toString('hex');
export const ROUTES = [
  { page: '/search?', url: 'https://shopee.co.id/api/v4/search/search_items?x=1', json: { total_count: 1, nomore: true, items: [{ item_basic: itemBasic }] } },
  { page: '/product/', url: 'https://shopee.co.id/api/v4/pdp/get_pc', json: pdpJson },
  { page: '/product/', url: 'https://shopee.co.id/api/v4/recommend/pdp_recommend', postData: '{"itemid":111}', json: { data: { units: [{ item: { item_basic: { ...itemBasic, itemid: 999, name: 'Other Mouse' } } }] } } },
  { page: '/product/', url: 'https://shopee.co.id/api/v2/item/get_ratings', json: { data: { ratings: [{ rating_star: 5, comment: 'Great mouse', author_username: 'buyer1', ctime: 1771988322, like_count: 3, images: ['https://img/1.jpg'], videos: [{ id: 'v1' }], product_items: [{ model_name: 'Black' }], ItemRatingReply: { comment: 'Thanks' } }], item_rating_summary: { rating_total: 1234, rating_count: [10, 20, 30, 40, 1134], rcount_with_context: 500, rcount_with_media: 200 }, has_more: false } } },
  { page: '/Komputer-cat.1', url: 'https://shopee.co.id/api/v4/recommend/recommend_v2', postData: '{"bundle":"category_landing_page","catid":1}', json: { data: { total: 1, units: [{ item: { item_basic: itemBasic } }] } } },
  { page: '/', url: 'https://shopee.co.id/api/v4/pages/get_category_tree', json: { data: { category_list: [{ catid: 1, display_name: 'Komputer', children: [{ catid: 11, display_name: 'Mouse' }] }] } } },
  { page: '/', url: 'https://shopee.co.id/api/v4/search/search_hint?keyword={query}', json: { keywords: [{ keyword: 'mouse wireless' }] } },
  { page: '/', url: 'https://shopee.co.id/api/v4/search/search_suggestion?bundle=popsearch', json: { data: { queries: [{ text: 'mouse' }] } } },
  { page: '/shop/222', url: 'https://shopee.co.id/api/v4/shop/get_shop_base_v2', json: { data: { shopid: 222, name: 'Logi Official', account: { username: 'logiofficial' }, rating_star: 4.9, item_count: 50, follower_count: 1000, response_rate: 99, response_time: 120, ctime: 1600000000, last_active_time: 1790679600, description: 'We sell mice.', is_official_shop: true, followed: false } } },
  { page: '/search_user?', url: 'https://shopee.co.id/api/v4/search/search_user?keyword=logi', json: { data: { users: [{ shopid: 222, username: 'logiofficial', shopname: 'Logi Official', follower_count: 1000, products: 50, shop_rating: 4.9, response_rate: 99, response_time: 120, is_official_shop: true, items: [{ item_basic: { shop_location: 'Jakarta' } }] }], total_count: 1 } } },
  { page: '/flash_sale', url: 'https://shopee.co.id/api/v4/flash_sale/get_all_sessions', json: { data: { sessions: [{ name: 'S1', start_time: 1790679600, end_time: 1790683200, is_ongoing: true }] } } },
  { page: '/flash_sale', url: 'https://shopee.co.id/api/v4/flash_sale/flash_sale_batch_get_items', json: { data: { items: [{ itemid: 111, shopid: 222, name: 'Mouse Wireless', price: 100000000, price_before_discount: 200000000, discount: '-50%', stock: 5, flash_sale_stock: 100, item_rating: { rating_star: 4.5 } }] } } },
  { page: '/cart', url: 'https://shopee.co.id/api/v4/cart/get', json: { data: { cart_blocks: [{ shops: [{ shopid: 222, shopname: 'Logi' }], items: [{ itemid: 111, shopid: 222, modelid: 1, name: 'Mouse', model_name: 'Black', price: 5000000, quantity: 2, checkout: true }] }] } } },
  { page: '/user/purchase/?type=6', url: 'https://shopee.co.id/api/v4/order/get_all_order_and_checkout_list', json: {
    new_data: {
      order_or_checkout_data: [
        {
          order_list_detail: {
            status: { list_view_status_label: { text: 'label_completed' } },
            info_card: {
              order_id: 999,
              final_total: 30492000000,
              order_list_cards: [
                {
                  shop_info: { shop_name: 'Logi' },
                  product_info: { item_groups: [{ items: [{ item_id: 111, shop_id: 222, name: 'Mouse', model_name: 'Black', amount: 1, order_price: 30492000000 }] }] },
                },
              ],
            },
          },
        },
      ],
    },
  } },
  { page: '/user/purchase/order/999', url: 'https://shopee.co.id/api/v4/order/get_order_detail', json: {
    data: {
      status: { status_label: { text: 'label_completed' } },
      info_card: {
        final_total: 30492000000,
        subtotal: 30000000000,
        currency: 'IDR',
        parcel_cards: [
          {
            shop_info: { shop_name: 'Logi' },
            product_info: { item_groups: [{ items: [{ item_id: 111, shop_id: 222, name: 'Mouse', model_name: 'Black', amount: 1, order_price: 30492000000 }] }] },
          },
        ],
      },
      payment_method: { payment_channel_name: { text: 'ShopeePay' } },
      pc_processing_info: { order_sn: 'SN1', create_time: 1790679600, pay_time: 1790679700, is_rated: true },
      pc_shipping: {
        fulfilment_carrier: { text: 'JNE' },
        forder_shipping_info_list: [
          { tracking_number: 'TRK1', tracking_info_list: [{ ctime: 1790680000, description: 'Delivered' }] },
        ],
      },
    },
  } },
  { page: '/user/voucher-wallet', url: 'https://shopee.co.id/api/v2/voucher_wallet/get_user_voucher_list', json: { data: { user_voucher_list: [{ voucher_code: 'SVC1', discount_value: 1000000000, min_spend: 1000000000, end_time: 1790779600, percentage_used: 10 }] } } },
  { page: '/user/coin', url: 'https://shopee.co.id/api/v4/coin/get_user_coins_summary', json: { data: { coin_info: { available_amount: 500000000, fe_available_amount: 5000 } } } },
  { page: '/user/coin', url: 'https://shopee.co.id/api/v4/coin/get_user_coin_transaction_list', json: { data: { coin_transactions: [{ ctime: 1790679600, amount: 100000000, name: 'Cashback' }] } } },
  { page: '/user/notifications/order', url: 'https://shopee.co.id/api/v4/notification/get_notifications?action_cate=4', json: { data: { actions: [{ title: hex('Order delivered'), content: hex('Rate your items'), createtime: 1790679600, id_info: { orderid: 999 } }] } } },
  { page: '/shop/222', url: 'https://shopee.co.id/api/v4/shop/get_shop_tab', json: { data: { decoration: [{ shop_voucher: { voucher_list: [{ promotionid: 1, voucher_code: 'SVC1', discount_value: 1000000000, min_spend: 1000000000, end_time: 1790779600 }, { promotionid: 2, voucher_code: 'SVC2', discount_value: 2000000000, min_spend: 0, is_claimed_before: true }, { promotionid: 3, voucher_code: 'SVC3', discount_value: 500000000, min_spend: 500000000, end_time: 1790779600, percentage_used: 50 }] } }] } } },
  { page: '/cart', url: 'https://shopee.co.id/api/v4/cart/update', postData: '{"itemid":111,"modelid":1,"action_type":1,"quantity":3}', json: { error: 0 } },
  { page: '/cart', url: 'https://shopee.co.id/api/v4/cart/update', postData: '{"itemid":111,"modelid":1,"action_type":2}', json: { error: 0 } },
  { page: '/cart', url: 'https://shopee.co.id/api/v4/cart/update', postData: '{"itemid":111,"modelid":1,"action_type":4,"checkout":true}', json: { error: 0 } },
  { page: '/checkout', url: 'https://shopee.co.id/api/v4/checkout/get', json: { checkout_price_data: { price_breakdown: [{ id: 'merchandise_total', value: 10000000 }, { id: 'estimated_shipping_fee', value: 900000 }], merchandise_subtotal: 10000000, shipping_subtotal: 900000, total_payable: 10900000 }, shoporders: [{ shop: { shop_name: 'Logi Official' }, items: [{ name: 'Mouse', model_name: 'Black', quantity: 2, price: 5000000 }], shipping_fee: 900000 }], shipping_orders: [], can_checkout: true } },
  { page: '/shop/222', url: 'https://shopee.co.id/api/v4/voucher_wallet/save_voucher', json: { data: { voucher: { voucher_code: 'SVC1' } } } },
  { page: '/shop/222', url: 'https://shopee.co.id/api/v4/shop/follow', json: { error: 0 } },
  { page: '/product/', url: 'https://shopee.co.id/api/v4/pages/like_items', json: { error: 0 } },
  { page: '/product/', url: 'https://shopee.co.id/api/v4/cart_panel/select_variation_pc', json: { data: { stock: 10 } } },
  { page: '/product/', url: 'https://shopee.co.id/api/v4/cart/add_to_cart', postData: '{"modelid":1}', json: { error: 0 } },
];
