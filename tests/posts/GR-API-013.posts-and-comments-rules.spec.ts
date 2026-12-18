import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, TAG } from '../../src/constants';
import type { Comment, Post } from '../../src/api';
import { etagVersion, strongEtag } from '../../src/utils/etag';
import { randomUuid, uniqueTag } from '../../src/utils/random';

/**
 * GR-API-013 - Posts and comments follow draft, publish, validation, trimming, limit,
 * relationship, visibility, and deletion rules.
 */
test.describe('GR-API-013 Posts and comments rules', () => {
  test(`GR-API-013 Posts and comments follow their rules for drafts, publishing, trimming, limits and visibility ${TAG.REGRESSION}`, async ({ api, anon, shop }) => {
    const tag = uniqueTag('grapi013');
    const author = await shop.createUser({ name: `Author ${tag}` });
    const commenter = await shop.createUser({ name: `Commenter ${tag}` });
    let post: Post;
    let trimmedComment: Comment;
    let boundaryComment: Comment;

    await test.step('1. Create an unpublished post by default and reject missing body and invalid status', async () => {
      const created = await api.posts.create({ user_id: author.id, title: `Draft ${tag}`, body: 'Body' });
      verify(created).hasStatus(HTTP.CREATED);
      post = created.body;
      shop.track('posts', post.id);
      expect(post.status).toBe('draft');
      expect(post.published_at).toBeNull();

      verify(await api.posts.create({ user_id: author.id, title: `No body ${tag}` })).isValidationError([
        fieldError('/body', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
      ]);
      verify(await api.posts.create({ user_id: author.id, title: `Invalid status ${tag}`, body: 'B', status: 'live' }))
        .isValidationError([fieldError('/status', FIELD_CODE.INVALID, FIELD_DETAIL.ENUM)]);
    });

    await test.step('2. Publish the post and return it to draft with published_at cleared', async () => {
      const published = await api.posts.patch(post.id, { status: 'published' });
      verify(published).hasStatus(HTTP.OK);
      expect(published.body.status).toBe('published');
      expect(published.body.published_at).toMatch(/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/);

      const drafted = await api.posts.patch(post.id, { status: 'draft' });
      verify(drafted).hasStatus(HTTP.OK);
      expect(drafted.body.status).toBe('draft');
      expect(drafted.body.published_at).toBeNull();
    });

    await test.step('3. Create a trimmed comment and verify the 2000-character limit', async () => {
      const created = await api.comments.create({ post_id: post.id, user_id: commenter.id, body: '  Nice post  ' });
      verify(created).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      trimmedComment = created.body;
      shop.track('comments', trimmedComment.id);
      expect(trimmedComment.body).toBe('Nice post');

      const boundary = await api.comments.create({ post_id: post.id, user_id: commenter.id, body: 'B'.repeat(2000) });
      verify(boundary).hasStatus(HTTP.CREATED);
      boundaryComment = boundary.body;
      shop.track('comments', boundaryComment.id);
      expect(boundaryComment.body).toHaveLength(2000);

      verify(await api.comments.create({ post_id: post.id, user_id: commenter.id, body: 'B'.repeat(2001) }))
        .isValidationError([fieldError('/body', FIELD_CODE.TOO_LONG, FIELD_DETAIL.TOO_LONG)]);
    });

    await test.step('4. Reject blank comment body and a nonexistent post reference', async () => {
      verify(await api.comments.create({ post_id: post.id, user_id: commenter.id, body: '   ' }))
        .isValidationError([fieldError('/body', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT)]);
      verify(await api.comments.create({ post_id: randomUuid(), user_id: commenter.id, body: 'Missing post' }))
        .isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED, {
          detail: DETAIL.MISSING_REF,
          errors: [fieldError('/post_id', FIELD_CODE.NOT_FOUND, DETAIL.noSuch('post'))],
        });
    });

    await test.step('5. Update only comment body with its strong ETag and reject other comment fields', async () => {
      const edited = await api.comments.patch(trimmedComment.id, { body: 'Edited' }, { ifMatch: strongEtag('W/"1"') });
      verify(edited).hasStatus(HTTP.OK);
      expect(edited.body.body).toBe('Edited');
      expect(etagVersion(edited.headers.etag)).toBe(2);

      verify(await api.comments.patch(trimmedComment.id, { post_id: post.id })).isValidationError([
        fieldError('/body', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
        fieldError('/post_id', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN),
      ]);
    });

    await test.step('6. Verify comment include, filtering, fields, and title-sorted posts', async () => {
      const postWithComments = await api.posts.get(post.id, { query: { include: 'comments' } });
      verify(postWithComments).hasStatus(HTTP.OK);
      const included = postWithComments.body.comments ?? [];
      expect(included).toHaveLength(2);
      expect(included.map((comment) => comment.id)).toEqual([trimmedComment.id, boundaryComment.id]);
      expect(included.map((comment) => comment.created_at)).toEqual([...included.map((comment) => comment.created_at)].sort());

      const comments = await api.comments.list({ 'filter[post_id]': post.id, include: 'user,post' });
      verify(comments).hasStatus(HTTP.OK);
      expect(comments.body.data).toHaveLength(2);
      for (const comment of comments.body.data) {
        expect(comment.user?.id).toBe(commenter.id);
        expect(comment.post?.id).toBe(post.id);
      }

      const selected = await api.comments.get(trimmedComment.id, { query: { 'fields[comments]': 'body' } });
      verify(selected).hasStatus(HTTP.OK);
      expect(Object.keys(selected.body).sort()).toEqual(['body', 'id']);
      expect(selected.body.body).toBe('Edited');
      verify(await api.comments.get(trimmedComment.id, { query: { 'fields[comments]': 'id' } }))
        .isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: 'fields names an unknown field: id.' });

      const authorPosts = await api.posts.list({ 'filter[user_id]': author.id, sort: 'title' });
      verify(authorPosts).hasStatus(HTTP.OK);
      expect(authorPosts.body.data.length).toBeGreaterThan(0);
      expect(authorPosts.body.data.every((row) => row.user_id === author.id)).toBe(true);
      expect(authorPosts.body.data.map((row) => row.title)).toEqual([...authorPosts.body.data.map((row) => row.title)].sort());
    });

    await test.step('7. Hide owned post from anonymous requests, then remove commenter and retain comments without users', async () => {
      verify(await anon.posts.get(post.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
      verify(await api.users.remove(commenter.id)).hasStatus(HTTP.NO_CONTENT);

      // `user` is only present with include=user (spec: Comment), so read the comments with it.
      const commentsAfterUserDelete = await api.comments.list({ 'filter[post_id]': post.id, include: 'user' });
      verify(commentsAfterUserDelete).hasStatus(HTTP.OK);
      expect(commentsAfterUserDelete.body.data).toHaveLength(2);
      for (const comment of commentsAfterUserDelete.body.data) {
        expect(comment.user_id).toBeNull();
        expect(comment.user).toBeNull();
      }
    });

    await test.step('8. Delete the post and verify its comments no longer exist or appear in the list', async () => {
      verify(await api.posts.remove(post.id)).hasStatus(HTTP.NO_CONTENT);
      for (const comment of [trimmedComment, boundaryComment]) {
        verify(await api.comments.get(comment.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
      }
      const remaining = await api.comments.list({ 'filter[post_id]': post.id });
      verify(remaining).hasStatus(HTTP.OK);
      expect(remaining.body.data).toEqual([]);
    });
  });
});
