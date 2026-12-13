export interface CartItem {
  itemid: number;
  shopid: number;
  modelid?: number;
  name: string;
  model_name?: string | null;
  price: number;
  price_before_discount?: number | null;
  quantity: number;
  item_stock?: number | null;
  currency?: string;
  /** Whether the line's checkbox is ticked, i.e. it would go to checkout. */
  checkout?: boolean;
}

export interface CartBlock {
  shops?: Array<{ shopname?: string; shopid: number }> | null;
  items?: CartItem[] | null;
}

export interface CartResponse {
  error?: number;
  error_msg?: string;
  data?: { cart_blocks?: CartBlock[] | null };
}
