/** Shapes of the GoRest v3 resources (see the OpenAPI spec). Money is in minor units (paise, cents). */
export type Uuid = string;

export interface Row {
  id: Uuid;
  read_only: boolean;
  created_at: string;
  updated_at: string;
}
export interface User extends Row { name: string; email: string; status: 'active' | 'inactive' }
export interface Post extends Row { user_id: Uuid | null; title: string; body: string; status: 'draft' | 'published'; published_at: string | null; comments?: Comment[]; user?: User | null }
export interface Comment extends Row { post_id: Uuid; user_id: Uuid | null; body: string; post?: Post | null; user?: User | null }
export interface Task extends Row { user_id: Uuid | null; title: string; description: string; due_on: string | null; priority: 'low' | 'medium' | 'high' | 'urgent'; status: 'todo' | 'in_progress' | 'done'; user?: User | null }
export interface Category { id: Uuid; name: string; slug: string; description: string }
export interface Currency { code: string; minor_unit: number; name: string; symbol: string }
export interface Country {
  alpha3: string;
  calling_code: string | null;
  code: string;
  currency_code: string | null;
  name: string;
  numeric_code: string;
  region: string | null;
  currency?: Currency;
}
export interface Product extends Row { category_id: Uuid; sku: string; name: string; description: string; price_minor: number; currency: string; stock: number | null; category?: Category }
export type CartStatus = 'active' | 'abandoned' | 'ordered';
export interface Cart extends Row { user_id: Uuid; currency: string; status: CartStatus; items?: CartItem[]; user?: User | null }
export interface CartItem extends Row { cart_id: Uuid; product_id: Uuid; quantity: number; currency: string; product?: Product | null }
export type OrderStatus = 'pending' | 'paid' | 'fulfilled' | 'cancelled' | 'refunded';
export interface Order extends Row { user_id: Uuid | null; cart_id: Uuid | null; currency: string; status: OrderStatus; total_minor: number; items?: OrderItem[]; user?: User | null }
export interface OrderItem { id: Uuid; order_id: Uuid; product_id: Uuid | null; sku: string; name: string; quantity: number; unit_price_minor: number; line_total_minor: number; currency: string; read_only: boolean; created_at: string }

export interface ListMeta { has_more: boolean; next_cursor: string | null; total: number | null }
export interface List<T> { data: T[]; meta: ListMeta }

export interface AccessToken { id: Uuid; label: string; scopes: string[]; is_primary: boolean; made_by: Uuid | null; rate_limit: number; created_at: string; expires_at: string; last4: string }
export interface AccessTokenCreated extends AccessToken { value: string }
export interface MyDataCount { cap: number; count: number }
export interface MyData { resources: Record<string, MyDataCount>; sample_data_at: string | null }

export interface FieldError { pointer: string; code: string; detail: string }
export interface Problem { type: string; title: string; status: number; detail: string; instance: string; code: string; request_id: string; errors?: FieldError[] }
