import { BaseApiClient } from '../../src/core/BaseApiClient';
import { Auth } from '../../src/auth/Auth';
import { env } from '../../config/environments';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, CONTENT_TYPE, DETAIL, HTTP, TAG } from '../../src/constants';
import { accessTokenCreatedSchema } from '../../src/schemas';
import { etagVersion, strongEtag } from '../../src/utils/etag';
import { uniqueEmail, uniqueTag } from '../../src/utils/random';
import { SseStream, type SseEvent } from '../../src/utils/sse';
import { test, expect } from '../../src/fixtures';

const EVENT_TIMEOUT_MS = 5000;
const QUIET_WINDOW_MS = 3000;

type ChangeData = {
  resource: string;
  action: string;
  id: string;
  version?: number;
  href: string;
};

interface OpenedStream {
  response: Response;
  stream?: SseStream;
}

const activeStreams = new Set<SseStream>();

const openStream = async (token: string, options: { lastEventId?: string; ticket?: string } = {}): Promise<OpenedStream> => {
  const controller = new AbortController();
  const url = new URL(BaseApiClient.url('/stream/changes'));
  if (options.ticket) url.searchParams.set('ticket', options.ticket);
  const headers: Record<string, string> = { Accept: 'text/event-stream', ...(token ? Auth.bearer(token).headers() : Auth.none().headers()) };
  if (options.lastEventId) headers['Last-Event-ID'] = options.lastEventId;
  const response = await fetch(url, { headers, signal: controller.signal });
  if (!response.ok || !response.body) return { response, stream: undefined };
  const stream = new SseStream(response.body, controller);
  activeStreams.add(stream);
  return { response, stream };
};

const closeStream = async (stream: SseStream | undefined): Promise<void> => {
  if (!stream) return;
  await stream.close();
  activeStreams.delete(stream);
};

const changeData = (event: SseEvent): ChangeData => JSON.parse(event.data) as ChangeData;
const expectChange = (event: SseEvent, expected: ChangeData): void => {
  expect(event.event).toBe('change');
  expect(changeData(event)).toEqual(expected);
};
const waitForExpectedChange = async (stream: SseStream, expected: ChangeData): Promise<SseEvent> => {
  const event = await stream.waitForEvent('change', EVENT_TIMEOUT_MS);
  expectChange(event, expected);
  return event;
};
const expectErrorProblem = async (response: Response, status: number): Promise<void> => {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type') ?? '').toMatch(CONTENT_TYPE.PROBLEM);
  const body = await response.json() as { status: number; code: string; instance: string; request_id: string };
  expect(body.status).toBe(status);
  expect(body.code).toBeDefined();
  expect(body.instance).toBe('/public/v3/stream/changes');
  expect(body.request_id).toBe(response.headers.get('x-request-id'));
};

test.describe('GR-API-011 Change stream own-write notifications', () => {
  test.afterEach(async () => {
    await Promise.all([...activeStreams].map((stream) => closeStream(stream)));
    activeStreams.clear();
  });

  test(`GR-API-011 own writes arrive once in commit order and excluded activity remains silent ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, shop, tracker }) => {
    const tag = uniqueTag('str');
    let primaryToken = '';
    let mainStream: SseStream | undefined;
    let taskId = '';
    let userId = '';
    let postId = '';
    let missedTaskId = '';
    let lastReceivedEventId = '';
    let scopedTokenId = '';
    let streamTicket = '';
    const taskChangeIds: string[] = [];

    await test.step('1. Open authenticated GET /stream/changes and verify the SSE response', async () => {
      primaryToken = env.token;
      expect(primaryToken).not.toBe('');
      const me = await api.myData.get();
      verify(me).hasStatus(HTTP.OK);
      expect(primaryToken).not.toBe('');
      const opened = await openStream(primaryToken);
      expect(opened.response.status).toBe(HTTP.OK);
      expect(opened.response.headers.get('content-type') ?? '').toMatch(/^text\/event-stream/);
      expect(opened.stream).toBeDefined();
      mainStream = opened.stream;
    });

    await test.step('2. Read retry and ready startup events', async () => {
      const retry = await mainStream!.waitForRetry(EVENT_TIMEOUT_MS);
      expect(Number.isInteger(retry)).toBe(true);
      expect(retry).toBeGreaterThan(0);
      const ready = await mainStream!.waitForEvent('ready', EVENT_TIMEOUT_MS);
      expect(ready.id).toBeTruthy();
      expect(JSON.parse(ready.data)).toEqual({});
      lastReceivedEventId = ready.id!;
    });

    await test.step('3. POST /tasks and verify the created row version', async () => {
      const created = await api.tasks.create({ title: `Stream ${tag}` });
      verify(created).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      taskId = created.body.id;
      shop.track('tasks', taskId);
    });

    await test.step('4. Receive the task-created event', async () => {
      const event = await waitForExpectedChange(mainStream!, { resource: 'tasks', action: 'created', id: taskId, version: 1, href: `/public/v3/tasks/${taskId}` });
      expect(event.id).toBeTruthy();
      lastReceivedEventId = event.id!;
      taskChangeIds.push(event.id!);
    });

    await test.step('5. PATCH /tasks/{id} to in_progress and verify version 2', async () => {
      const updated = await api.tasks.patch(taskId, { status: 'in_progress' });
      verify(updated).hasStatus(HTTP.OK);
      expect(etagVersion(updated.headers.etag)).toBe(2);
    });

    await test.step('6. Receive the task-updated version 2 event', async () => {
      const event = await waitForExpectedChange(mainStream!, { resource: 'tasks', action: 'updated', id: taskId, version: 2, href: `/public/v3/tasks/${taskId}` });
      lastReceivedEventId = event.id!;
      taskChangeIds.push(event.id!);
    });

    await test.step('7. PATCH priority with If-Match and Prefer return=minimal, then receive version 3', async () => {
      const current = await api.tasks.get(taskId);
      verify(current).hasStatus(HTTP.OK);
      const updated = await api.tasks.patch(taskId, { priority: 'high' }, { ifMatch: strongEtag(current.headers.etag), prefer: 'return=minimal' });
      verify(updated).hasStatus(HTTP.NO_CONTENT).hasNoBody().hasHeader('etag', '"3"').hasHeader('preference-applied', 'return=minimal');
      const event = await waitForExpectedChange(mainStream!, { resource: 'tasks', action: 'updated', id: taskId, version: 3, href: `/public/v3/tasks/${taskId}` });
      lastReceivedEventId = event.id!;
      taskChangeIds.push(event.id!);
    });

    await test.step('8. DELETE the task and receive its last-version delete event', async () => {
      const current = await api.tasks.get(taskId);
      verify(current).hasStatus(HTTP.OK);
      expect(etagVersion(current.headers.etag)).toBe(3);
      verify(await api.tasks.remove(taskId, { ifMatch: strongEtag(current.headers.etag) })).hasStatus(HTTP.NO_CONTENT);
      const event = await waitForExpectedChange(mainStream!, { resource: 'tasks', action: 'deleted', id: taskId, version: 3, href: `/public/v3/tasks/${taskId}` });
      lastReceivedEventId = event.id!;
      taskChangeIds.push(event.id!);
    });

    await test.step('9. Assert task change event IDs are distinct and were not repeated', async () => {
      expect(taskChangeIds).toHaveLength(4);
      expect(new Set(taskChangeIds).size).toBe(taskChangeIds.length);
      expect(lastReceivedEventId).toBeTruthy();
      await mainStream!.expectNoEvent('change', 500);
    });

    await test.step('10. Create a user and post and verify both change events in commit order', async () => {
      const user = await api.users.create({ name: `Stream User ${tag}`, email: uniqueEmail('stream') });
      verify(user).hasStatus(HTTP.CREATED);
      userId = user.body.id;
      shop.track('users', userId);
      const userEvent = await waitForExpectedChange(mainStream!, { resource: 'users', action: 'created', id: userId, version: 1, href: `/public/v3/users/${userId}` });
      lastReceivedEventId = userEvent.id!;
      const post = await api.posts.create({ user_id: userId, title: `Stream post ${tag}`, body: 'x' });
      verify(post).hasStatus(HTTP.CREATED);
      postId = post.body.id;
      shop.track('posts', postId);
      const postEvent = await waitForExpectedChange(mainStream!, { resource: 'posts', action: 'created', id: postId, version: 1, href: `/public/v3/posts/${postId}` });
      expect(userEvent.id).not.toBe(postEvent.id);
      lastReceivedEventId = postEvent.id!;
    });

    await test.step('11. A failed task write returns 422 and emits no change event', async () => {
      verify(await api.tasks.create({ title: `Bad ${tag}`, priority: 'critical' } as Record<string, unknown>)).isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED);
      await mainStream!.expectNoEvent('change', QUIET_WINDOW_MS);
    });

    await test.step('12. Reads succeed without emitting change events', async () => {
      verify(await api.tasks.list()).hasStatus(HTTP.OK);
      verify(await api.users.get(userId)).hasStatus(HTTP.OK);
      await mainStream!.expectNoEvent('change', QUIET_WINDOW_MS);
    });

    await test.step('13. A write against sample data returns 403 and emits no change event', async () => {
      const samples = await api.as(Auth.none()).users.list({ 'page[size]': 10 });
      verify(samples).hasStatus(HTTP.OK);
      const sample = samples.body.data.find((candidate) => candidate.read_only);
      expect(sample).toBeDefined();
      verify(await api.users.patch(sample!.id, { name: `Hacked ${tag}` })).isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.READ_ONLY });
      await mainStream!.expectNoEvent('change', QUIET_WINDOW_MS);
    });

    await test.step('14. Delete the post and user and receive deletion notifications', async () => {
      const postDelete = await api.posts.remove(postId);
      verify(postDelete).hasStatus(HTTP.NO_CONTENT);
      const postEvent = await mainStream!.waitForEvent('change', EVENT_TIMEOUT_MS);
      expect(changeData(postEvent)).toMatchObject({ resource: 'posts', action: 'deleted', id: postId });
      lastReceivedEventId = postEvent.id!;
      const userDelete = await api.users.remove(userId);
      verify(userDelete).hasStatus(HTTP.NO_CONTENT);
      const userEvent = await mainStream!.waitForEvent('change', EVENT_TIMEOUT_MS);
      expect(changeData(userEvent)).toMatchObject({ resource: 'users', action: 'deleted', id: userId });
      lastReceivedEventId = userEvent.id!;
    });

    await test.step('15. Disconnect, create a task while offline, and retain the last received event ID', async () => {
      await closeStream(mainStream);
      mainStream = undefined;
      const created = await api.tasks.create({ title: `Missed ${tag}` });
      verify(created).hasStatus(HTTP.CREATED);
      missedTaskId = created.body.id;
      shop.track('tasks', missedTaskId);
    });

    await test.step('16. Reconnect with Last-Event-ID and receive the missed change or a reset', async () => {
      const opened = await openStream(primaryToken, { lastEventId: lastReceivedEventId });
      expect(opened.response.status).toBe(HTTP.OK);
      expect(opened.response.headers.get('content-type') ?? '').toMatch(/^text\/event-stream/);
      expect(opened.stream).toBeDefined();
      mainStream = opened.stream;
      const event = await mainStream!.waitForAnyEvent(['change', 'reset'], EVENT_TIMEOUT_MS);
      expect(['change', 'reset']).toContain(event.event);
      if (event.event === 'change') expect(changeData(event)).toMatchObject({ resource: 'tasks', action: 'created', id: missedTaskId });
    });

    await test.step('17. Create a one-time stream ticket and validate its format and expiry', async () => {
      const ticket = await api.raw.send<{ ticket: string; expires_at: string }>('POST', '/stream/tickets', { headers: { 'Content-Type': 'application/json' } });
      verify(ticket).hasStatus(HTTP.CREATED);
      expect(ticket.body.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const expiresAt = Date.parse(ticket.body.expires_at);
      expect(expiresAt).toBeGreaterThan(Date.now() + 45_000);
      expect(expiresAt).toBeLessThan(Date.now() + 75_000);
      streamTicket = ticket.body.ticket;
    });

    await test.step('18. Open the event stream using the ticket without Authorization', async () => {
      const opened = await openStream('', { ticket: streamTicket });
      expect(opened.response.status).toBe(HTTP.OK);
      expect(opened.response.headers.get('content-type') ?? '').toMatch(/^text\/event-stream/);
      expect(opened.stream).toBeDefined();
      mainStream = opened.stream;
      const ready = await mainStream!.waitForEvent('ready', EVENT_TIMEOUT_MS);
      expect(JSON.parse(ready.data)).toEqual({});
    });

    await test.step('19. Reusing the one-time stream ticket is refused with Problem Details', async () => {
      await closeStream(mainStream);
      mainStream = undefined;
      const reused = await openStream('', { ticket: streamTicket });
      expect(reused.response.status).toBeGreaterThanOrEqual(400);
      expect(reused.response.status).toBeLessThan(500);
      await expectErrorProblem(reused.response, reused.response.status);
    });

    await test.step('20. A token with only users:read scope is refused access to the change stream', async () => {
      const created = await api.accessTokens.create({ label: `nostream-${tag}`, scopes: ['users:read'] });
      verify(created).hasStatus(HTTP.CREATED).matchesSchema(accessTokenCreatedSchema);
      tracker.trackToken(created.body.id);
      scopedTokenId = created.body.id;
      const forbidden = await openStream(created.body.value);
      expect(forbidden.response.status).toBe(HTTP.FORBIDDEN);
      expect(forbidden.response.headers.get('www-authenticate')).toBe('Bearer error="insufficient_scope", scope="stream:read"');
      await expectErrorProblem(forbidden.response, HTTP.FORBIDDEN);
    });

    await test.step('21. Cleanup revokes the scoped token and removes any remaining created rows', async () => {
      if (scopedTokenId) verify(await api.accessTokens.revoke(scopedTokenId)).hasStatus(HTTP.NO_CONTENT);
      tracker.track('tasks', taskId);
      tracker.track('tasks', missedTaskId);
      tracker.track('users', userId);
      tracker.track('posts', postId);
      expect(lastReceivedEventId).toBeTruthy();
    });

  });
});
