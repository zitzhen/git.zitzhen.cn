export interface SessionUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
}

export interface SiteFeatures {
  oauth: boolean;
  uploads: boolean;
  repoImageCache: boolean;
  publicReadToken: boolean;
}

export interface SiteConfig {
  owner: string;
  siteName: string;
  r2PublicOrigin: string;
  configured: boolean;
  features: SiteFeatures;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: SessionUser | null;
  site: SiteConfig;
}

export interface RepoSummary {
  name: string;
  description: string | null;
  language: string | null;
  languageColor: string | null;
  stars: number;
  starred: boolean;
  defaultBranch: string;
  license: string | null;
  updatedAt: string;
  homepage: string | null;
  topics: string[];
  openIssuesCount: number;
  archived: boolean;
  pinned?: boolean;
}

export interface ProfileData {
  accountType?: "User" | "Organization";
  login: string;
  name: string | null;
  avatarUrl: string;
  bio: string | null;
  location: string | null;
  websiteUrl: string | null;
  company: string | null;
  followers: number;
  following: number;
  profileReadme: string | null;
  profileReadmeRepo?: string | null;
  profileReadmePath?: string | null;
  profileReadmeRef?: string | null;
  profileReadmeImageMap?: Record<string, string>;
  pinnedRepos: RepoSummary[];
  repos: RepoSummary[];
}

export interface RepoDetail extends RepoSummary {
  branches: string[];
  tags: string[];
  latestRelease: {
    tagName: string;
    name: string;
    publishedAt: string;
  } | null;
}

export interface TreeEntry {
  name: string;
  path: string;
  type: "dir" | "file" | "symlink" | "submodule";
  size: number;
  sha: string;
}

export interface TreeResponse {
  ref: string;
  path: string;
  entries: TreeEntry[];
  readme: {
    name: string;
    path: string;
    content: string;
    imageMap?: Record<string, string>;
  } | null;
  latestCommit: CommitSummary | null;
}

export interface BlobResponse {
  ref: string;
  path: string;
  name: string;
  sha: string;
  size: number;
  isBinary: boolean;
  isTooLarge: boolean;
  mimeHint: string;
  content: string | null;
  rawUrl: string;
  cachedImageUrl?: string | null;
}

export interface CommitSummary {
  sha: string;
  shortSha: string;
  message: string;
  messageBody: string;
  authorName: string;
  authorLogin: string | null;
  authorAvatarUrl: string | null;
  date: string;
}

export interface CommitFileChange {
  filename: string;
  previousFilename?: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch: string | null;
}

export interface CommitDetail extends CommitSummary {
  additions: number;
  deletions: number;
  files: CommitFileChange[];
}

export interface LabelItem {
  name: string;
  color: string;
  description?: string | null;
}

export interface ReactionSummary {
  content: "+1" | "-1" | "laugh" | "confused" | "heart" | "hooray" | "rocket" | "eyes";
  count: number;
  viewerReacted: boolean;
}

export interface IssueSummary {
  number: number;
  title: string;
  state: "open" | "closed";
  authorLogin: string;
  authorAvatarUrl: string;
  createdAt: string;
  updatedAt: string;
  commentsCount: number;
  labels: LabelItem[];
}

export interface IssueComment {
  id: number;
  authorLogin: string;
  authorAvatarUrl: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  authorAssociation: string;
}

export interface IssueDetail extends IssueSummary {
  body: string;
  authorAssociation: string;
  reactions: ReactionSummary[];
  comments: IssueComment[];
}

export interface PullSummary {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  authorLogin: string;
  authorAvatarUrl: string;
  createdAt: string;
  updatedAt: string;
  commentsCount: number;
  labels: LabelItem[];
  baseRef: string;
  headRef: string;
}

export interface PullReviewCommentItem {
  id: string;
  databaseId: number;
  authorLogin: string;
  authorAvatarUrl: string;
  body: string;
  createdAt: string;
  state: "PENDING" | "SUBMITTED";
  viewerCanUpdate: boolean;
  viewerCanDelete: boolean;
}

export interface PullReviewThread {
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
  comments: PullReviewCommentItem[];
}

export interface PullTimelineEvent {
  id: string;
  type: "comment" | "review";
  authorLogin: string;
  authorAvatarUrl: string;
  body: string;
  createdAt: string;
  reviewState?: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
}

export interface PullDetail extends PullSummary {
  nodeId: string;
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commitsCount: number;
  commits: CommitSummary[];
  timeline: PullTimelineEvent[];
  reviewThreads: PullReviewThread[];
  pendingReviewId: string | null;
  pendingCommentsCount: number;
}

export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
  downloadCount: number;
  browserDownloadUrl: string;
}

export interface ReleaseItem {
  id: number;
  tagName: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  authorLogin: string;
  authorAvatarUrl: string;
  publishedAt: string;
  htmlUrl: string;
  tarballUrl: string;
  zipballUrl: string;
  assets: ReleaseAsset[];
}

export interface SsrInitialData {
  auth: AuthMeResponse;
  site: SiteConfig;
  theme: "dark" | "light";
  lang: "zh" | "en";
  origin: string;
  profile?: ProfileData;
  repo?: RepoDetail;
  tree?: { key: string; data: TreeResponse };
  blob?: { key: string; data: BlobResponse };
  commits?: { key: string; data: CommitSummary[] };
  commitDetail?: { key: string; data: CommitDetail };
  issues?: { key: string; data: IssueSummary[] };
  issueDetail?: { key: string; data: IssueDetail };
  pulls?: { key: string; data: PullSummary[] };
  pullDetail?: { key: string; data: PullDetail };
  pullFiles?: { key: string; data: CommitFileChange[] };
  releases?: { key: string; data: ReleaseItem[] };
  notFound?: boolean;
}

