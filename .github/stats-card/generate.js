// Draws the README stats card. github-readme-stats asks for all of the figures
// in one GraphQL query, which takes GitHub about 10 seconds for this account and
// often times out, so this asks for them in parts and draws the same card.
//
// Usage: GITHUB_TOKEN=... node generate.js <username> <output.svg>
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

// The package doesn't export these two, so they are imported by path. Its
// version is pinned exactly: check them when it changes.
const CORE = "./node_modules/@stats-organization/github-readme-stats-core/build";
const { calculateRank } = await import(`${CORE}/calculateRank.js`);
const { renderStatsCard } = await import(`${CORE}/cards/stats.js`);

const ATTEMPTS = 5;
const PAUSE_MS = 5_000;
const TIMEOUT_MS = 30_000;

const [username, outputPath] = process.argv.slice(2);
const token = process.env.GITHUB_TOKEN;

if (!username || !outputPath || !token) {
  throw new Error("Usage: GITHUB_TOKEN=... node generate.js <username> <output.svg>");
}

/** Call the GitHub API, trying again until `read` finds a complete answer. */
async function request(name, path, options, read) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`https://api.github.com/${path}`, {
        ...options,
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      return read(await response.json());
    } catch (error) {
      console.log(`${name}: attempt ${attempt} failed: ${error.message}`);

      if (attempt === ATTEMPTS) {
        throw new Error(`Could not fetch ${name}`, { cause: error });
      }

      await sleep(PAUSE_MS * attempt);
    }
  }
}

/** Fetch some fields of the user. */
function fetchUser(name, fields) {
  const query = `query ($login: String!) { user(login: $login) { ${fields} } }`;
  const body = JSON.stringify({ query, variables: { login: username } });

  return request(name, "graphql", { method: "POST", body }, ({ data, errors }) => {
    if (errors || !data?.user) {
      throw new Error(errors?.[0]?.message ?? "no user in the answer");
    }

    return data.user;
  });
}

/** Count all of the user's commits, which only the search API can do. */
function fetchCommitCount() {
  const path = `search/commits?per_page=1&q=author:${encodeURIComponent(username)}`;

  return request("commits", path, {}, (result) => {
    if (result.incomplete_results || !Number.isInteger(result.total_count)) {
      throw new Error("incomplete search results");
    }

    return result.total_count;
  });
}

const profile = await fetchUser(
  "profile",
  `name
  login
  followers { totalCount }
  repositories(first: 100, ownerAffiliations: OWNER, orderBy: { direction: DESC, field: STARGAZERS }) {
    nodes { stargazerCount }
  }`,
);
const work = await fetchUser(
  "pull requests and issues",
  "pullRequests { totalCount } issues { totalCount }",
);
const contributions = await fetchUser(
  "reviews",
  "contributionsCollection { totalPullRequestReviewContributions }",
);
const { repositoriesContributedTo } = await fetchUser(
  "repositories contributed to",
  `repositoriesContributedTo(contributionTypes: [COMMIT, ISSUE, PULL_REQUEST, REPOSITORY]) {
    totalCount
  }`,
);

const figures = {
  commits: await fetchCommitCount(),
  prs: work.pullRequests.totalCount,
  issues: work.issues.totalCount,
  reviews: contributions.contributionsCollection.totalPullRequestReviewContributions,
  stars: profile.repositories.nodes.reduce((sum, repo) => sum + repo.stargazerCount, 0),
  followers: profile.followers.totalCount,
};
const rank = calculateRank({ all_commits: true, ...figures });
console.log({ ...figures, contributedTo: repositoriesContributedTo.totalCount, rank });

const card = renderStatsCard(
  {
    name: profile.name || profile.login,
    totalStars: figures.stars,
    totalCommits: figures.commits,
    totalPRs: figures.prs,
    totalIssues: figures.issues,
    contributedTo: repositoriesContributedTo.totalCount,
    rank,
  },
  { theme: "dark", show_icons: true, include_all_commits: true },
  username,
);
await writeFile(outputPath, card);
