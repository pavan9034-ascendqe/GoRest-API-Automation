import type { APIRequestContext } from '@playwright/test';
import { env } from '../../config/environments';
import { Auth, type AuthStrategy } from '../auth/Auth';
import type { ApiLogger } from '../core/ApiLogger';
import { BaseApiClient } from '../core/BaseApiClient';
import type { ApiResponse } from '../core/ApiResponse';
import { ResourceApi } from './ResourceApi';
import type {
  AccessToken, AccessTokenCreated, Cart, CartItem, Category, Comment, Country, Currency, List, MyData, Order, OrderItem, Post, Product, Task, User,
} from './models';

/** Endpoints that are not plain collections. */
class ToolsApi extends BaseApiClient {
  status(code: number | string) { return this.send<{ status?: number; description?: string; title?: string; instance?: string; request_id?: string }>('GET', `/http/status/${code}`); }
  delay(ms: number, opts: { timeout?: number } = {}) { return this.send<{ delay_ms: number }>('GET', `/http/delay/${ms}`, opts); }
  uuid() { return this.send<{ uuid: string }>('GET', '/http/uuid'); }
  ip() { return this.send<{ ip: string }>('GET', '/http/ip'); }
}
class MyDataApi extends BaseApiClient {
  get(): Promise<ApiResponse<MyData>> { return this.send('GET', '/my-data'); }
}
class AccessTokensApi extends BaseApiClient {
  list(): Promise<ApiResponse<List<AccessToken>>> { return this.send('GET', '/access-tokens'); }
  get(id: string): Promise<ApiResponse<AccessToken>> { return this.send('GET', `/access-tokens/${id}`); }
  create(body: Record<string, unknown>): Promise<ApiResponse<AccessTokenCreated>> { return this.send('POST', '/access-tokens', { body: { json: body } }); }
  revoke(id: string): Promise<ApiResponse<unknown>> { return this.send('DELETE', `/access-tokens/${id}`); }
}

/**
 * Facade over every GoRest v3 endpoint, bound to one token (the main token by default).
 *
 *   api.users.create({...});                 // main token
 *   api.as(Auth.bearer(scoped)).users.list(); // the same clients with another token
 *   api.as(Auth.none()).users.list();         // anonymous
 */
export class GoRestApi {
  readonly users: ResourceApi<User>;
  readonly posts: ResourceApi<Post>;
  readonly comments: ResourceApi<Comment>;
  readonly tasks: ResourceApi<Task>;
  readonly products: ResourceApi<Product>;
  readonly carts: ResourceApi<Cart>;
  readonly cartItems: ResourceApi<CartItem>;
  readonly orders: ResourceApi<Order>;
  readonly orderItems: ResourceApi<OrderItem>;
  readonly categories: ResourceApi<Category>;
  readonly countries: ResourceApi<Country>;
  readonly currencies: ResourceApi<Currency>;
  readonly accessTokens: AccessTokensApi;
  readonly myData: MyDataApi;
  readonly tools: ToolsApi;
  /** Raw access for odd requests (any method, path, body, headers). */
  readonly raw: ResourceApi<unknown>;

  constructor(
    private readonly request: APIRequestContext,
    private readonly logger: ApiLogger,
    readonly auth: AuthStrategy = Auth.bearer(env.token),
  ) {
    const args = [request, logger, auth] as const;
    this.users = ResourceApi.of('/users', ...args);
    this.posts = ResourceApi.of('/posts', ...args);
    this.comments = ResourceApi.of('/comments', ...args);
    this.tasks = ResourceApi.of('/tasks', ...args);
    this.products = ResourceApi.of('/products', ...args);
    this.carts = ResourceApi.of('/carts', ...args);
    this.cartItems = ResourceApi.of('/cart-items', ...args);
    this.orders = ResourceApi.of('/orders', ...args);
    this.orderItems = ResourceApi.of('/order-items', ...args);
    this.categories = ResourceApi.of('/categories', ...args);
    this.countries = ResourceApi.of('/countries', ...args);
    this.currencies = ResourceApi.of('/currencies', ...args);
    this.raw = ResourceApi.of('', ...args);
    this.accessTokens = new AccessTokensApi(...args);
    this.myData = new MyDataApi(...args);
    this.tools = new ToolsApi(...args);
  }

  /** The same clients, authenticated another way (scoped token, wrong token, no token). */
  as(auth: AuthStrategy): GoRestApi {
    return new GoRestApi(this.request, this.logger, auth);
  }
}

export * from './models';
