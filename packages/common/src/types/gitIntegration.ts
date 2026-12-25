export type GitIntegrationConfiguration = {
    enabled: boolean;
    installationId?: string;
};

export type PullRequestCreated = {
    prTitle: string;
    prUrl: string;
};

export type GitRepo = { name: string; fullName: string; ownerLogin: string };

/**
 * A single entry of a repository directory listing.
 * `size` is 0 when the provider does not report it (GitLab tree API).
 */
export type GitFileEntry = {
    name: string;
    path: string;
    type: 'file' | 'dir';
    size: number;
    sha: string;
};

/**
 * Result of reading a path in the repository: either the content of a file
 * or the entries of a directory.
 */
export type GitFileOrDirectory =
    | { type: 'directory'; entries: GitFileEntry[] }
    | { type: 'file'; content: string; sha: string; path: string };

export type GitPullRequestState = 'open' | 'closed' | 'merged';

/**
 * A pull request (GitHub) / merge request (GitLab) of the project's
 * repository, resolved live from the provider API.
 */
export type GitPullRequest = {
    title: string;
    url: string;
    number: number;
    state: GitPullRequestState;
    createdAt: string;
    headBranch: string;
    baseBranch: string;
    author: string | null;
};

export type ApiGitFileOrDirectoryResponse = {
    status: 'ok';
    results: GitFileOrDirectory;
};

export type ApiGitFileDeletedResponse = {
    status: 'ok';
    results: { deleted: true };
};

export type ApiGitPullRequestsResponse = {
    status: 'ok';
    results: GitPullRequest[];
};
