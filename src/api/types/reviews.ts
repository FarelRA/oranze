export interface Rating {
  rating_star: number;
  comment?: string | null;
  author_username?: string | null;
  anonymous?: boolean;
  /** Unix seconds. */
  ctime: number;
  like_count?: number | null;
  images?: string[] | null;
  videos?: unknown[] | null;
  product_items?: Array<{ model_name?: string | null }> | null;
  ItemRatingReply?: { comment?: string | null } | null;
}

export interface RatingSummary {
  rating_total: number;
  /** Counts for 1★..5★, in that order. */
  rating_count: number[];
  rcount_with_context?: number;
  rcount_with_media?: number;
}

export interface RatingsResponse {
  error?: number;
  error_msg?: string;
  data?: {
    ratings?: Rating[] | null;
    item_rating_summary?: RatingSummary | null;
    has_more?: boolean;
  };
}

