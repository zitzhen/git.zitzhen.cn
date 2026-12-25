import { Hono } from "hono";
import type { ProfileData, RepoSummary } from "../../shared/types";
import { ApiError, GITFLARE_USER_AGENT, requireOwner } from "../lib/constants";
import type { AppEnv } from "../lib/env";
import { githubGraphQL, githubRest } from "../lib/github";
import { resolveMarkdownImageMap } from "../lib/repo-image-cache";

const profile = new Hono<AppEnv>();

const PROFILE_QUERY = `
  fragment RepoFields on Repository {
    name
    isPrivate
    description
    stargazerCount
    viewerHasStarred
    updatedAt
    homepageUrl
    isArchived
    defaultBranchRef { name }
    primaryLanguage { name color }
    licenseInfo { spdxId }
    issues(states: OPEN) { totalCount }
    repositoryTopics(first: 8) { nodes { topic { name } } }
  }

  query ProfileOverview($login: String!) {
    repositoryOwner(login: $login) {
      __typename
      login
      avatarUrl
      ... on User {
        name
        bio
        location
        websiteUrl
        company
        followers { totalCount }
        following { totalCount }
        pinnedItems(first: 6, types: [REPOSITORY]) {
          nodes {
            ... on Repository {
              ...RepoFields
            }
          }
        }
        repositories(first: 100, privacy: PUBLIC, ownerAffiliations: OWNER, orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes {
            ...RepoFields
          }
        }
        profileRepo: repository(name: $login) {
          isPrivate
          defaultBranchRef {
            name
            target { oid }
          }
          object(expression: "HEAD:README.md") {
            ... on Blob { text }
          }
        }
      }
      ... on Organization {
        name
        description
        location
        websiteUrl
        pinnedItems(first: 6, types: [REPOSITORY]) {
          nodes {
            ... on Repository {
              ...RepoFields
            }
          }
        }
        repositories(first: 100, privacy: PUBLIC, orderBy: { field: UPDATED_AT, direction: DESC }) {
          nodes {
            ...RepoFields
          }
        }
        orgProfileRepo: repository(name: ".github") {
          isPrivate
          defaultBranchRef {
            name
            target { oid }
          }
          profileReadme: object(expression: "HEAD:profile/README.md") {
            ... on Blob { text }
          }
          rootReadme: object(expression: "HEAD:README.md") {
            ... on Blob { text }
          }
        }
      }
    }
  }
`;

interface GqlRepoNode {
  name: string;
  isPrivate: boolean;
  description: string | null;
  stargazerCount: number;
  viewerHasStarred: boolean;
  updatedAt: string;
  homepageUrl: string | null;
  isArchived: boolean;
  defaultBranchRef: { name: string } | null;
  primaryLanguage: { name: string; color: string | null } | null;
  licenseInfo: { spdxId: string | null } | null;
  issues: { totalCount: number };
  repositoryTopics: { nodes: Array<{ topic: { name: string } }> };
}

interface GqlUserOwner {
  __typename: "User";
  login: string;
  avatarUrl: string;
  name: string | null;
  bio: string | null;
  location: string | null;
  websiteUrl: string | null;
  company: string | null;
  followers: { totalCount: number };
  following: { totalCount: number };
  pinnedItems: { nodes: Array<GqlRepoNode | null> };
  repositories: { nodes: Array<GqlRepoNode | null> };
  profileRepo: {
    isPrivate: boolean;
    defaultBranchRef: { name: string; target?: { oid?: string } | null } | null;
    object: { text?: string } | null;
  } | null;
}

interface GqlOrgOwner {
  __typename: "Organization";
  login: string;
  avatarUrl: string;
  name: string | null;
  description: string | null;
  location: string | null;
  websiteUrl: string | null;
  pinnedItems: { nodes: Array<GqlRepoNode | null> };
  repositories: { nodes: Array<GqlRepoNode | null> };
  orgProfileRepo: {
    isPrivate: boolean;
    defaultBranchRef: { name: string; target?: { oid?: string } | null } | null;
    profileReadme: { text?: string } | null;
    rootReadme: { text?: string } | null;
  } | null;
}

interface RestRepo {
  name: string;
  private: boolean;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  default_branch: string;
  license: { spdx_id: string | null } | null;
  updated_at: string;
  homepage: string | null;
  topics?: string[];
  open_issues_count: number;
  archived: boolean;
}

function mapGqlRepo(n: GqlRepoNode, pinned = false): RepoSummary {
  return {
    name: n.name,
    description: n.description,
    language: n.primaryLanguage?.name ?? null,
    languageColor: n.primaryLanguage?.color ?? null,
    stars: n.stargazerCount,
    starred: Boolean(n.viewerHasStarred),
    defaultBranch: n.defaultBranchRef?.name || "main",
    license: n.licenseInfo?.spdxId && n.licenseInfo.spdxId !== "NOASSERTION" ? n.licenseInfo.spdxId : null,
    updatedAt: n.updatedAt,
    homepage: n.homepageUrl || null,
    topics: n.repositoryTopics.nodes.map((t) => t.topic.name),
    openIssuesCount: n.issues.totalCount,
    archived: n.isArchived,
    pinned,
  };
}

function mapRestRepos(restRepos: RestRepo[]): RepoSummary[] {
  return restRepos
    .filter((r) => !r.private)
    .map((r) => ({
      name: r.name,
      description: r.description,
      language: r.language,
      languageColor: null,
      stars: r.stargazers_count,
      starred: false,
      defaultBranch: r.default_branch || "main",
      license: r.license?.spdx_id && r.license.spdx_id !== "NOASSERTION" ? r.license.spdx_id : null,
      updatedAt: r.updated_at,
      homepage: r.homepage || null,
      topics: r.topics ?? [],
      openIssuesCount: r.open_issues_count,
      archived: r.archived,
    }));
}

async function fetchRawTextOrNull(owner: string, repo: string, ref: string, path: string): Promise<string | null> {
  try {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${encodedPath}`;
    const res = await fetch(url, { headers: { "User-Agent": GITFLARE_USER_AGENT } });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

profile.get("/", async (c) => {
  const owner = requireOwner(c.env);
  const hasToken = Boolean(c.get("session")?.accessToken || c.env.GITHUB_PUBLIC_READ_TOKEN);

  if (hasToken) {
    const data = await githubGraphQL<{
      repositoryOwner: GqlUserOwner | GqlOrgOwner | null;
    }>(c, PROFILE_QUERY, { login: owner }, { cacheTtlSec: 60, allowPartialData: true });

    const account = data.repositoryOwner;
    if (!account) {
      throw new ApiError(404, `GitHub account "${owner}" not found`);
    }

    const pinnedNodes = (account.pinnedItems?.nodes ?? []).filter((n): n is GqlRepoNode =>
      Boolean(n && !n.isPrivate)
    );
    const pinnedNames = new Set(pinnedNodes.map((n) => n.name));
    const pinnedRepos = pinnedNodes.map((n) => mapGqlRepo(n, true));
    const repos = (account.repositories?.nodes ?? [])
      .filter((n): n is GqlRepoNode => Boolean(n && !n.isPrivate))
      .map((n) => mapGqlRepo(n, pinnedNames.has(n.name)));

    if (account.__typename === "Organization") {
      let profileReadme: string | null = null;
      let profileReadmeRepo: string | null = null;
      let profileReadmePath: string | null = null;
      let profileReadmeRef: string | null = null;
      let profileReadmeImageMap: Record<string, string> | undefined;

      if (account.orgProfileRepo && !account.orgProfileRepo.isPrivate) {
        const ref = account.orgProfileRepo.defaultBranchRef?.name || "main";
        const commitSha = account.orgProfileRepo.defaultBranchRef?.target?.oid ?? null;
        if (typeof account.orgProfileRepo.profileReadme?.text === "string") {
          profileReadme = account.orgProfileRepo.profileReadme.text;
          profileReadmeRepo = ".github";
          profileReadmePath = "profile/README.md";
          profileReadmeRef = ref;
        } else if (typeof account.orgProfileRepo.rootReadme?.text === "string") {
          profileReadme = account.orgProfileRepo.rootReadme.text;
          profileReadmeRepo = ".github";
          profileReadmePath = "README.md";
          profileReadmeRef = ref;
        }
        if (profileReadme && profileReadmeRepo && profileReadmePath && profileReadmeRef) {
          const baseDir = profileReadmePath.includes("/")
            ? profileReadmePath.slice(0, profileReadmePath.lastIndexOf("/"))
            : "";
          profileReadmeImageMap = await resolveMarkdownImageMap(c, {
            owner: account.login,
            repoName: profileReadmeRepo,
            refName: profileReadmeRef,
            baseDir,
            content: profileReadme,
            commitSha,
          });
        }
      }

      const result: ProfileData = {
        accountType: "Organization",
        login: account.login,
        name: account.name,
        avatarUrl: account.avatarUrl,
        bio: account.description,
        location: account.location,
        websiteUrl: account.websiteUrl || null,
        company: null,
        followers: 0,
        following: 0,
        profileReadme,
        profileReadmeRepo,
        profileReadmePath,
        profileReadmeRef,
        ...(profileReadmeImageMap ? { profileReadmeImageMap } : {}),
        pinnedRepos,
        repos,
      };
      return c.json(result);
    }

    const hasUserReadme =
      account.profileRepo && !account.profileRepo.isPrivate && typeof account.profileRepo.object?.text === "string";
    const userReadmeText = hasUserReadme ? (account.profileRepo?.object?.text ?? null) : null;
    const userReadmeRef = hasUserReadme ? account.profileRepo?.defaultBranchRef?.name || "main" : null;
    const userReadmeImageMap =
      userReadmeText && userReadmeRef
        ? await resolveMarkdownImageMap(c, {
            owner: account.login,
            repoName: account.login,
            refName: userReadmeRef,
            baseDir: "",
            content: userReadmeText,
            commitSha: account.profileRepo?.defaultBranchRef?.target?.oid ?? null,
          })
        : undefined;

    const result: ProfileData = {
      accountType: "User",
      login: account.login,
      name: account.name,
      avatarUrl: account.avatarUrl,
      bio: account.bio,
      location: account.location,
      websiteUrl: account.websiteUrl || null,
      company: account.company,
      followers: account.followers.totalCount,
      following: account.following.totalCount,
      profileReadme: userReadmeText,
      profileReadmeRepo: hasUserReadme ? account.login : null,
      profileReadmePath: hasUserReadme ? "README.md" : null,
      profileReadmeRef: userReadmeRef,
      ...(userReadmeImageMap ? { profileReadmeImageMap: userReadmeImageMap } : {}),
      pinnedRepos,
      repos,
    };
    return c.json(result);
  }

  // Fallback to REST if no PAT is set yet (supports both User and Organization accounts)
  const account = await githubRest<{
    type?: string;
    login: string;
    name: string | null;
    avatar_url: string;
    bio: string | null;
    location: string | null;
    blog: string | null;
    company: string | null;
    followers: number;
    following: number;
  }>(c, `/users/${owner}`, { cacheTtlSec: 60 });

  if (account.type === "Organization") {
    const [orgDetails, orgRepos] = await Promise.all([
      githubRest<{
        name: string | null;
        description: string | null;
        location: string | null;
        blog: string | null;
      }>(c, `/orgs/${owner}`, { cacheTtlSec: 60 }).catch(() => null),
      githubRest<RestRepo[]>(c, `/orgs/${owner}/repos?type=public&sort=updated&per_page=100`, { cacheTtlSec: 60 }),
    ]);

    const repos = mapRestRepos(orgRepos);
    let profileReadme: string | null = null;
    let profileReadmeRepo: string | null = null;
    let profileReadmePath: string | null = null;
    let profileReadmeRef: string | null = null;

    const dotGithub = repos.find((r) => r.name.toLowerCase() === ".github");
    let profileReadmeImageMap: Record<string, string> | undefined;
    if (dotGithub) {
      const ref = dotGithub.defaultBranch || "main";
      const readmeText = await fetchRawTextOrNull(account.login, dotGithub.name, ref, "profile/README.md");
      if (readmeText !== null) {
        profileReadme = readmeText;
        profileReadmeRepo = dotGithub.name;
        profileReadmePath = "profile/README.md";
        profileReadmeRef = ref;
        profileReadmeImageMap = await resolveMarkdownImageMap(c, {
          owner: account.login,
          repoName: dotGithub.name,
          refName: ref,
          baseDir: "profile",
          content: readmeText,
        });
      }
    }

    const result: ProfileData = {
      accountType: "Organization",
      login: account.login,
      name: orgDetails?.name ?? account.name,
      avatarUrl: account.avatar_url,
      bio: orgDetails?.description ?? account.bio,
      location: orgDetails?.location ?? account.location,
      websiteUrl: orgDetails?.blog || account.blog || null,
      company: null,
      followers: 0,
      following: 0,
      profileReadme,
      profileReadmeRepo,
      profileReadmePath,
      profileReadmeRef,
      ...(profileReadmeImageMap ? { profileReadmeImageMap } : {}),
      pinnedRepos: repos.slice(0, 4),
      repos,
    };
    return c.json(result);
  }

  const restRepos = await githubRest<RestRepo[]>(
    c,
    `/users/${owner}/repos?type=owner&sort=updated&per_page=100`,
    { cacheTtlSec: 60 }
  );
  const repos = mapRestRepos(restRepos);

  const result: ProfileData = {
    accountType: "User",
    login: account.login,
    name: account.name,
    avatarUrl: account.avatar_url,
    bio: account.bio,
    location: account.location,
    websiteUrl: account.blog || null,
    company: account.company,
    followers: account.followers,
    following: account.following,
    profileReadme: null,
    profileReadmeRepo: null,
    profileReadmePath: null,
    profileReadmeRef: null,
    pinnedRepos: repos.slice(0, 4),
    repos,
  };
  return c.json(result);
});

export default profile;
