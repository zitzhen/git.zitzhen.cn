import { Hono, type Context } from "hono";
import type {
  CommitFileChange,
  CommitSummary,
  PullDetail,
  PullReviewThread,
  PullSummary,
  PullTimelineEvent,
} from "../../shared/types";
import { ApiError, requireOwner, validateRepoName } from "../lib/constants";
import type { AppEnv } from "../lib/env";
import {
  assertPublicRepoObject,
  ensurePublicRepo,
  githubGraphQL,
  githubRest,
  requireUserToken,
} from "../lib/github";

const pulls = new Hono<AppEnv>();

/**
 * Archived PRs are only visible to users with triage+ on GitHub. The shared
 * GITHUB_PUBLIC_READ_TOKEN belongs to the admin, so GitHub returns archived PRs
 * to it; they must never be served to anonymous visitors. Returns the set of
 * archived PR numbers among `numbers` (empty when the viewer uses their own token,
 * since GitHub itself enforces visibility for them).
 */
async function findArchivedPulls(
  c: Context<AppEnv>,
  owner: string,
  repoName: string,
  numbers: number[]
): Promise<Set<number>> {
  const archived = new Set<number>();
  if (c.get("session")?.accessToken || numbers.length === 0) return archived;
  const fields = numbers.map((n) => `p${n}: pullRequest(number: ${Number(n)}) { number isArchived }`).join("\n");
  const data = await githubGraphQL<{
    repository: Record<string, { number: number; isArchived: boolean } | null> | null;
  }>(
    c,
    `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${fields} } }`,
    { owner, repo: repoName },
    { cacheTtlSec: 20, allowPartialData: true }
  );
  for (const pr of Object.values(data.repository ?? {})) {
    if (pr?.isArchived) archived.add(pr.number);
  }
  return archived;
}

const PULL_DETAIL_QUERY = `
  query PullRequestDetail($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      isPrivate
      pullRequest(number: $number) {
        id
        isArchived
        number
        title
        body
        state
        isDraft
        createdAt
        updatedAt
        additions
        deletions
        changedFiles
        baseRefName
        headRefName
        author { login avatarUrl }
        labels(first: 20) { nodes { name color description } }
        commits(first: 50) {
          totalCount
          nodes {
            commit {
              oid
              abbreviatedOid
              messageHeadline
              messageBody
              committedDate
              author {
                name
                user { login avatarUrl }
              }
            }
          }
        }
        comments(first: 100) {
          nodes {
            id
            body
            createdAt
            author { login avatarUrl }
          }
        }
        reviews(first: 100) {
          nodes {
            id
            state
            body
            createdAt
            author { login avatarUrl }
          }
        }
        reviewThreads(first: 100) {
          nodes {
            id
            path
            diffSide
            line
            startLine
            originalLine
            isResolved
            isOutdated
            viewerCanResolve
            viewerCanUnresolve
            comments(first: 50) {
              nodes {
                id
                databaseId
                body
                createdAt
                state
                viewerCanUpdate
                viewerCanDelete
                author { login avatarUrl }
              }
            }
          }
        }
      }
    }
  }
`;

// List pull requests
pulls.get("/:repo/pulls", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  await ensurePublicRepo(c, repoName);

  const state = c.req.query("state") || "open";
  const page = Math.max(1, Number(c.req.query("page") || "1") || 1);
  const ghState = ["open", "closed", "all"].includes(state) ? state : "open";

  const raw = await githubRest<
    Array<{
      number: number;
      title: string;
      state: "open" | "closed";
      merged_at: string | null;
      draft: boolean;
      user: { login: string; avatar_url: string } | null;
      created_at: string;
      updated_at: string;
      comments?: number;
      labels: Array<{ name: string; color: string; description?: string | null }>;
      base: { ref: string };
      head: { ref: string };
    }>
  >(c, `/repos/${owner}/${repoName}/pulls?state=${ghState}&per_page=30&page=${page}`, {
    cacheTtlSec: 20,
  });

  const archived = await findArchivedPulls(c, owner, repoName, raw.map((pr) => pr.number));
  const list: PullSummary[] = raw.filter((pr) => !archived.has(pr.number)).map((pr) => ({
    number: pr.number,
    title: pr.title,
    state: pr.merged_at ? "merged" : pr.state,
    draft: Boolean(pr.draft),
    authorLogin: pr.user?.login ?? "ghost",
    authorAvatarUrl: pr.user?.avatar_url ?? "",
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    commentsCount: pr.comments ?? 0,
    labels: pr.labels.map((l) => ({ name: l.name, color: `#${l.color}`, description: l.description })),
    baseRef: pr.base.ref,
    headRef: pr.head.ref,
  }));

  return c.json({ pulls: list, page });
});

// PR detail + GraphQL reviewThreads + current user's synced PENDING review
pulls.get("/:repo/pulls/:number", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const num = Number(c.req.param("number"));
  if (!Number.isInteger(num) || num <= 0) throw new ApiError(400, "Invalid pull request number");

  const data = await githubGraphQL<{
    repository: {
      isPrivate: boolean;
      pullRequest: {
        id: string;
        isArchived: boolean;
        number: number;
        title: string;
        body: string;
        state: "OPEN" | "CLOSED" | "MERGED";
        isDraft: boolean;
        createdAt: string;
        updatedAt: string;
        additions: number;
        deletions: number;
        changedFiles: number;
        baseRefName: string;
        headRefName: string;
        author: { login: string; avatarUrl: string } | null;
        labels: { nodes: Array<{ name: string; color: string; description: string | null }> };
        commits: {
          totalCount: number;
          nodes: Array<{
            commit: {
              oid: string;
              abbreviatedOid: string;
              messageHeadline: string;
              messageBody: string;
              committedDate: string;
              author: { name: string | null; user: { login: string; avatarUrl: string } | null } | null;
            };
          }>;
        };
        comments: {
          nodes: Array<{ id: string; body: string; createdAt: string; author: { login: string; avatarUrl: string } | null }>;
        };
        reviews: {
          nodes: Array<{
            id: string;
            state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
            body: string;
            createdAt: string;
            author: { login: string; avatarUrl: string } | null;
          }>;
        };
        reviewThreads: {
          nodes: Array<{
            id: string;
            path: string;
            diffSide: "LEFT" | "RIGHT";
            line: number | null;
            startLine: number | null;
            originalLine: number | null;
            isResolved: boolean;
            isOutdated: boolean;
            viewerCanResolve: boolean;
            viewerCanUnresolve: boolean;
            comments: {
              nodes: Array<{
                id: string;
                databaseId: number;
                body: string;
                createdAt: string;
                state: "PENDING" | "SUBMITTED";
                viewerCanUpdate: boolean;
                viewerCanDelete: boolean;
                author: { login: string; avatarUrl: string } | null;
              }>;
            };
          }>;
        };
      } | null;
    } | null;
  }>(c, PULL_DETAIL_QUERY, { owner, repo: repoName, number: num }, { cacheTtlSec: 20 });

  assertPublicRepoObject(data.repository);
  const pr = data.repository?.pullRequest;
  if (!pr || (pr.isArchived && !c.get("session")?.accessToken)) throw new ApiError(404, "Pull request not found");

  const viewerLogin = c.get("session")?.user.login;
  const pendingReview = viewerLogin
    ? pr.reviews.nodes.find((r) => r.state === "PENDING" && r.author?.login === viewerLogin)
    : null;

  const timeline: PullTimelineEvent[] = [
    ...pr.comments.nodes.map(
      (cm): PullTimelineEvent => ({
        id: cm.id,
        type: "comment",
        authorLogin: cm.author?.login ?? "ghost",
        authorAvatarUrl: cm.author?.avatarUrl ?? "",
        body: cm.body,
        createdAt: cm.createdAt,
      })
    ),
    ...pr.reviews.nodes
      .filter((r) => r.state !== "PENDING" && (r.body.trim().length > 0 || r.state !== "COMMENTED"))
      .map(
        (r): PullTimelineEvent => ({
          id: r.id,
          type: "review",
          authorLogin: r.author?.login ?? "ghost",
          authorAvatarUrl: r.author?.avatarUrl ?? "",
          body: r.body,
          createdAt: r.createdAt,
          reviewState: r.state,
        })
      ),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const reviewThreads: PullReviewThread[] = pr.reviewThreads.nodes.map((th) => ({
    id: th.id,
    path: th.path,
    diffSide: th.diffSide,
    line: th.line,
    startLine: th.startLine,
    originalLine: th.originalLine,
    isResolved: th.isResolved,
    isOutdated: th.isOutdated,
    viewerCanResolve: th.viewerCanResolve,
    viewerCanUnresolve: th.viewerCanUnresolve,
    comments: th.comments.nodes.map((cm) => ({
      id: cm.id,
      databaseId: cm.databaseId,
      authorLogin: cm.author?.login ?? "ghost",
      authorAvatarUrl: cm.author?.avatarUrl ?? "",
      body: cm.body,
      createdAt: cm.createdAt,
      state: cm.state,
      viewerCanUpdate: cm.viewerCanUpdate,
      viewerCanDelete: cm.viewerCanDelete,
    })),
  }));

  const pendingCommentsCount = reviewThreads.reduce(
    (sum, th) => sum + th.comments.filter((cm) => cm.state === "PENDING").length,
    0
  );

  const commits: CommitSummary[] = pr.commits.nodes.map(({ commit }) => ({
    sha: commit.oid,
    shortSha: commit.abbreviatedOid,
    message: commit.messageHeadline,
    messageBody: commit.messageBody,
    authorName: commit.author?.name ?? "Unknown",
    authorLogin: commit.author?.user?.login ?? null,
    authorAvatarUrl: commit.author?.user?.avatarUrl ?? null,
    date: commit.committedDate,
  }));

  const detail: PullDetail = {
    nodeId: pr.id,
    number: pr.number,
    title: pr.title,
    body: pr.body,
    state: pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : "open",
    draft: pr.isDraft,
    authorLogin: pr.author?.login ?? "ghost",
    authorAvatarUrl: pr.author?.avatarUrl ?? "",
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    commentsCount: timeline.length,
    labels: pr.labels.nodes.map((l) => ({ name: l.name, color: `#${l.color}`, description: l.description })),
    baseRef: pr.baseRefName,
    headRef: pr.headRefName,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    commitsCount: pr.commits.totalCount,
    commits,
    timeline,
    reviewThreads,
    pendingReviewId: pendingReview?.id ?? null,
    pendingCommentsCount,
  };

  return c.json(detail);
});

// PR changed files & unified patches
pulls.get("/:repo/pulls/:number/files", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const num = Number(c.req.param("number"));
  if (!Number.isInteger(num) || num <= 0) throw new ApiError(400, "Invalid pull request number");
  await ensurePublicRepo(c, repoName);
  if ((await findArchivedPulls(c, owner, repoName, [num])).has(num)) throw new ApiError(404, "Pull request not found");

  const rawFiles = await githubRest<
    Array<{
      filename: string;
      previous_filename?: string;
      status: string;
      additions: number;
      deletions: number;
      changes: number;
      patch?: string;
    }>
  >(c, `/repos/${owner}/${repoName}/pulls/${num}/files?per_page=100`, { cacheTtlSec: 30 });

  const files: CommitFileChange[] = rawFiles.map((f) => ({
    filename: f.filename,
    previousFilename: f.previous_filename,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    changes: f.changes,
    patch: f.patch ?? null,
  }));

  return c.json({ files });
});

// Helper: ensure a PENDING PullRequestReview exists for the viewer and return its GraphQL ID
async function ensurePendingReviewId(
  c: Parameters<typeof githubGraphQL>[0],
  token: string,
  pullRequestId: string,
  existingPendingReviewId?: string | null
): Promise<string> {
  if (existingPendingReviewId) return existingPendingReviewId;

  const created = await githubGraphQL<{
    addPullRequestReview: { pullRequestReview: { id: string } };
  }>(
    c,
    `mutation StartPendingReview($pullRequestId: ID!) {
      addPullRequestReview(input: { pullRequestId: $pullRequestId }) {
        pullRequestReview { id }
      }
    }`,
    { pullRequestId },
    { token, bypassCache: true }
  );
  return created.addPullRequestReview.pullRequestReview.id;
}

// Create an inline review thread (either added to synced PENDING review or published as single comment)
pulls.post("/:repo/pulls/:number/reviews/comments", async (c) => {
  const repoName = validateRepoName(c.req.param("repo"));
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  const payload = (await c.req.json()) as {
    pullRequestId?: string;
    pendingReviewId?: string | null;
    mode?: "pending" | "single";
    path?: string;
    body?: string;
    line?: number;
    startLine?: number | null;
    side?: "LEFT" | "RIGHT";
  };

  if (!payload.pullRequestId || !payload.path || !payload.body?.trim() || !payload.line) {
    throw new ApiError(400, "Missing required inline review comment fields");
  }

  const side = payload.side === "LEFT" ? "LEFT" : "RIGHT";
  const isMultiLine = Boolean(payload.startLine && payload.startLine !== payload.line);
  const startLine = isMultiLine ? Math.min(payload.startLine!, payload.line) : undefined;
  const endLine = isMultiLine ? Math.max(payload.startLine!, payload.line) : payload.line;

  if (payload.mode === "single") {
    // Publish immediately as a standalone COMMENTED review containing this inline thread
    const pendingId = await ensurePendingReviewId(c, token, payload.pullRequestId, null);
    await githubGraphQL(
      c,
      `mutation AddInlineThread($input: AddPullRequestReviewThreadInput!) {
        addPullRequestReviewThread(input: $input) { thread { id } }
      }`,
      {
        input: {
          pullRequestReviewId: pendingId,
          path: payload.path,
          body: payload.body.trim(),
          line: endLine,
          side,
          ...(startLine ? { startLine, startSide: side } : {}),
        },
      },
      { token, bypassCache: true }
    );
    await githubGraphQL(
      c,
      `mutation SubmitSingleCommentReview($pullRequestReviewId: ID!) {
        submitPullRequestReview(input: { pullRequestReviewId: $pullRequestReviewId, event: COMMENT }) {
          pullRequestReview { id state }
        }
      }`,
      { pullRequestReviewId: pendingId },
      { token, bypassCache: true }
    );
    return c.json({ ok: true, mode: "single" }, 201);
  }

  // Synced Pending Review mode
  const reviewId = await ensurePendingReviewId(c, token, payload.pullRequestId, payload.pendingReviewId);
  const res = await githubGraphQL<{
    addPullRequestReviewThread: { thread: { id: string } };
  }>(
    c,
    `mutation AddPendingThread($input: AddPullRequestReviewThreadInput!) {
      addPullRequestReviewThread(input: $input) { thread { id } }
    }`,
    {
      input: {
        pullRequestReviewId: reviewId,
        path: payload.path,
        body: payload.body.trim(),
        line: endLine,
        side,
        ...(startLine ? { startLine, startSide: side } : {}),
      },
    },
    { token, bypassCache: true }
  );

  return c.json({ ok: true, mode: "pending", pendingReviewId: reviewId, threadId: res.addPullRequestReviewThread.thread.id }, 201);
});

// Reply to an existing review thread (optionally attached to Pending Review)
pulls.post("/:repo/pulls/:number/reviews/threads/:threadId/replies", async (c) => {
  const repoName = validateRepoName(c.req.param("repo"));
  const threadId = c.req.param("threadId");
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  const payload = (await c.req.json()) as {
    body?: string;
    mode?: "pending" | "single";
    pullRequestId?: string;
    pendingReviewId?: string | null;
  };
  if (!payload.body?.trim()) throw new ApiError(400, "Reply body is required");

  let pullRequestReviewId: string | undefined;
  if (payload.mode === "pending" && payload.pullRequestId) {
    pullRequestReviewId = await ensurePendingReviewId(c, token, payload.pullRequestId, payload.pendingReviewId);
  }

  await githubGraphQL(
    c,
    `mutation ReplyReviewThread($input: AddPullRequestReviewThreadReplyInput!) {
      addPullRequestReviewThreadReply(input: $input) {
        comment { id }
      }
    }`,
    {
      input: {
        pullRequestReviewThreadId: threadId,
        body: payload.body.trim(),
        ...(pullRequestReviewId ? { pullRequestReviewId } : {}),
      },
    },
    { token, bypassCache: true }
  );

  return c.json({ ok: true, pendingReviewId: pullRequestReviewId ?? payload.pendingReviewId ?? null }, 201);
});

// Edit a pending/owned review comment
pulls.patch("/:repo/pulls/:number/reviews/comments/:commentId", async (c) => {
  const repoName = validateRepoName(c.req.param("repo"));
  const commentId = c.req.param("commentId");
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  const payload = (await c.req.json()) as { body?: string };
  if (!payload.body?.trim()) throw new ApiError(400, "Comment body is required");

  await githubGraphQL(
    c,
    `mutation UpdateReviewComment($id: ID!, $body: String!) {
      updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) {
        pullRequestReviewComment { id body }
      }
    }`,
    { id: commentId, body: payload.body.trim() },
    { token, bypassCache: true }
  );
  return c.json({ ok: true });
});

// Delete a pending/owned review comment
pulls.delete("/:repo/pulls/:number/reviews/comments/:commentId", async (c) => {
  const repoName = validateRepoName(c.req.param("repo"));
  const commentId = c.req.param("commentId");
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  await githubGraphQL(
    c,
    `mutation DeleteReviewComment($id: ID!) {
      deletePullRequestReviewComment(input: { id: $id }) {
        pullRequestReview { id }
      }
    }`,
    { id: commentId },
    { token, bypassCache: true }
  );
  return c.json({ ok: true });
});

// Resolve or Unresolve a review thread
pulls.post("/:repo/pulls/:number/reviews/threads/:threadId/resolve", async (c) => {
  const repoName = validateRepoName(c.req.param("repo"));
  const threadId = c.req.param("threadId");
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  const payload = (await c.req.json()) as { resolved?: boolean };
  const mutation = payload.resolved
    ? `mutation ResolveThread($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }`
    : `mutation UnresolveThread($threadId: ID!) { unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } } }`;

  await githubGraphQL(c, mutation, { threadId }, { token, bypassCache: true });
  return c.json({ ok: true, isResolved: Boolean(payload.resolved) });
});

// Submit a Pending Review (or submit a standalone summary review if no pending review exists yet)
pulls.post("/:repo/pulls/:number/reviews/submit", async (c) => {
  const repoName = validateRepoName(c.req.param("repo"));
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  const payload = (await c.req.json()) as {
    pullRequestId?: string;
    pendingReviewId?: string | null;
    event?: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
    body?: string;
  };
  if (!payload.pullRequestId) throw new ApiError(400, "Missing pullRequestId");

  const event = payload.event && ["COMMENT", "APPROVE", "REQUEST_CHANGES"].includes(payload.event)
    ? payload.event
    : "COMMENT";

  if (payload.pendingReviewId) {
    await githubGraphQL(
      c,
      `mutation SubmitPendingReview($pullRequestReviewId: ID!, $event: PullRequestReviewEvent!, $body: String) {
        submitPullRequestReview(input: { pullRequestReviewId: $pullRequestReviewId, event: $event, body: $body }) {
          pullRequestReview { id state }
        }
      }`,
      { pullRequestReviewId: payload.pendingReviewId, event, body: payload.body?.trim() || undefined },
      { token, bypassCache: true }
    );
  } else {
    await githubGraphQL(
      c,
      `mutation AddAndSubmitReview($pullRequestId: ID!, $event: PullRequestReviewEvent!, $body: String) {
        addPullRequestReview(input: { pullRequestId: $pullRequestId, event: $event, body: $body }) {
          pullRequestReview { id state }
        }
      }`,
      { pullRequestId: payload.pullRequestId, event, body: payload.body?.trim() || undefined },
      { token, bypassCache: true }
    );
  }

  return c.json({ ok: true });
});

// Discard a Pending Review
pulls.delete("/:repo/pulls/:number/reviews/:reviewId", async (c) => {
  const repoName = validateRepoName(c.req.param("repo"));
  const reviewId = c.req.param("reviewId");
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  await githubGraphQL(
    c,
    `mutation DiscardPendingReview($pullRequestReviewId: ID!) {
      deletePullRequestReview(input: { pullRequestReviewId: $pullRequestReviewId }) {
        pullRequestReview { id }
      }
    }`,
    { pullRequestReviewId: reviewId },
    { token, bypassCache: true }
  );
  return c.json({ ok: true });
});

export default pulls;
