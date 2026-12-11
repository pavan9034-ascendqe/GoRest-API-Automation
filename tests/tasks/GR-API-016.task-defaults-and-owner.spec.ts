import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, TAG } from '../../src/constants';
import type { Task, User } from '../../src/api';
import { randomUuid, uniqueTag } from '../../src/utils/random';

/**
 * GR-API-016 - Tasks keep defaults, validate calendar dates and remain after their owner is deleted.
 * Requirement: GR-REQ-TSK-01
 */
test.describe('GR-API-016 Task defaults and owner deletion', () => {
  test(`GR-API-016 Task defaults, validation, filters and owner deletion ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, shop }) => {
    const tag = uniqueTag('tsk');
    let owner: User;
    let taskA: Task;
    let taskB: Task;
    let taskC: Task;
    const createdTasks: Task[] = [];

    await test.step('1. POST a task with only a title: defaults are description empty, due_on null, medium, todo and no owner', async () => {
      const res = await api.tasks.create({ title: `Only Title ${tag}` });
      verify(res).hasStatus(HTTP.CREATED);
      expect(res.body).toMatchObject({
        title: `Only Title ${tag}`,
        description: '',
        due_on: null,
        priority: 'medium',
        status: 'todo',
        user_id: null,
      });
      shop.track('tasks', res.body.id);
      createdTasks.push(res.body);
    });

    await test.step('2. POST priority critical: 422 invalid enum on /priority', async () => {
      verify(await api.tasks.create({ title: 'T', priority: 'critical' }))
        .isValidationError([fieldError('/priority', FIELD_CODE.INVALID, FIELD_DETAIL.ENUM)]);
    });

    await test.step('3. Reject impossible and non-leap calendar dates with the exact due_on format error', async () => {
      for (const due_on of ['2031-02-30', '2031-02-29', '29/02/2032']) {
        verify(await api.tasks.create({ title: 'T', due_on }))
          .isValidationError([fieldError('/due_on', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT)]);
      }
    });

    await test.step('4. POST a task with leap-day due_on 2032-02-29: 201 and the date is preserved', async () => {
      const res = await api.tasks.create({ title: `Leap Day ${tag}`, due_on: '2032-02-29' });
      verify(res).hasStatus(HTTP.CREATED);
      expect(res.body.due_on).toBe('2032-02-29');
      shop.track('tasks', res.body.id);
      createdTasks.push(res.body);
    });

    await test.step('5. POST a title padded with spaces: 201 and title is trimmed', async () => {
      const res = await api.tasks.create({ title: `  Padded ${tag}  ` });
      verify(res).hasStatus(HTTP.CREATED);
      expect(res.body.title).toBe(`Padded ${tag}`);
      shop.track('tasks', res.body.id);
      createdTasks.push(res.body);
    });

    await test.step('6. POST a 201-character title: 422 too_long on /title', async () => {
      verify(await api.tasks.create({ title: 'T'.repeat(201) }))
        .isValidationError([fieldError('/title', FIELD_CODE.TOO_LONG, FIELD_DETAIL.TOO_LONG)]);
    });

    await test.step('7. POST for an unknown user: 422 not_found on /user_id', async () => {
      verify(await api.tasks.create({ title: 'T', user_id: randomUuid() }))
        .isValidationError([fieldError('/user_id', FIELD_CODE.NOT_FOUND, DETAIL.noSuch('user'))], DETAIL.MISSING_REF);
    });

    await test.step('8. Create the owner and three tasks A, B and C with low, high and urgent priorities', async () => {
      owner = await shop.createUser({ name: `Task Owner ${tag}` });
      const taskBodies = [
        { title: `A ${tag}`, user_id: owner.id, priority: 'low' },
        { title: `B ${tag}`, user_id: owner.id, priority: 'high' },
        { title: `C ${tag}`, user_id: owner.id, priority: 'urgent' },
      ];
      const tasks: Task[] = [];
      for (const body of taskBodies) {
        const res = await api.tasks.create(body);
        verify(res).hasStatus(HTTP.CREATED);
        shop.track('tasks', res.body.id);
        tasks.push(res.body);
      }
      [taskA, taskB, taskC] = tasks;
      expect(tasks.map((task) => task.priority)).toEqual(['low', 'high', 'urgent']);
    });

    await test.step('9. PATCH task A to done then back to todo: both updates return the requested status', async () => {
      const done = await api.tasks.patch(taskA.id, { status: 'done' });
      verify(done).hasStatus(HTTP.OK);
      expect(done.body.status).toBe('done');
      const todo = await api.tasks.patch(taskA.id, { status: 'todo' });
      verify(todo).hasStatus(HTTP.OK);
      expect(todo.body.status).toBe('todo');
    });

    await test.step('10. PATCH task B to in_progress and clear due_on: 200 with both values preserved', async () => {
      const res = await api.tasks.patch(taskB.id, { status: 'in_progress', due_on: null });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body).toMatchObject({ status: 'in_progress', due_on: null });
    });

    await test.step('11. Filter by high,urgent and sort by title: tasks B then C', async () => {
      const res = await api.tasks.list({ 'filter[user_id]': owner.id, 'filter[priority]': 'high,urgent', sort: 'title' });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((task) => task.id)).toEqual([taskB.id, taskC.id]);
    });

    await test.step('12. Filter by todo,in_progress and sort by descending title: tasks C, B, A', async () => {
      const res = await api.tasks.list({ 'filter[user_id]': owner.id, 'filter[status]': 'todo,in_progress', sort: '-title' });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((task) => task.id)).toEqual([taskC.id, taskB.id, taskA.id]);
    });

    await test.step('13. Reject unsupported priority filter and sort with the exact invalid-parameter details', async () => {
      verify(await api.tasks.list({ 'filter[priority]': 'critical' }))
        .isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('filter') });
      verify(await api.tasks.list({ sort: 'priority' }))
        .isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('sort') });
    });

    await test.step('14. GET task A with include=user: the response includes its owner', async () => {
      const res = await api.tasks.get(taskA.id, { query: { include: 'user' } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.user).toMatchObject({ id: owner.id, name: owner.name, email: owner.email });
    });

    await test.step('15. DELETE the owner: 204', async () => {
      verify(await api.users.remove(owner.id)).hasStatus(HTTP.NO_CONTENT);
    });

    await test.step('16. GET tasks A, B and C after owner deletion: user_id null and other fields unchanged', async () => {
      const expected = [
        { id: taskA.id, title: taskA.title, priority: 'low', status: 'todo' },
        { id: taskB.id, title: taskB.title, priority: 'high', status: 'in_progress' },
        { id: taskC.id, title: taskC.title, priority: 'urgent', status: 'todo' },
      ];
      for (const task of expected) {
        const res = await api.tasks.get(task.id);
        verify(res).hasStatus(HTTP.OK);
        expect(res.body).toMatchObject({ ...task, user_id: null });
      }
    });

    await test.step('17. GET task A with include=user after deletion: user is null', async () => {
      const res = await api.tasks.get(taskA.id, { query: { include: 'user' } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.user).toBeNull();
    });

    await test.step('18. Filter by the deleted owner id: 200 with an empty task list', async () => {
      const res = await api.tasks.list({ 'filter[user_id]': owner.id });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data).toEqual([]);
    });

    expect(createdTasks.length).toBe(3);
  });
});
