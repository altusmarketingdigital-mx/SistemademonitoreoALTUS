import {
  getGithubSettings, getResource, insertGithubEvent, kvGet, kvSet, pruneGithubEvents,
  upsertResource, type GithubCommitItem,
} from '../db.js';
import { base, finalize } from '../lib/evaluate.js';
import { errMsg, HttpError, mapLimit, request } from '../lib/http.js';
import { notify } from '../notify.js';
import type { CollectResult, Provider, Resource, Status } from '../types.js';

const API = 'https://api.github.com';

interface RepoHeadState {
  sha?: string;
  pushedAt?: string;
  workflowId?: number;
  workflowStatus?: string;
}

function ghHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'InfraMonitor-ALTUS/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

const ghGet = <T = any>(path: string, token: string) =>
  request<T>(`${API}${path}`, { headers: ghHeaders(token), timeoutMs: 15_000 });

function loadHeads(): Record<string, RepoHeadState> {
  try {
    return JSON.parse(kvGet('github_repo_heads') || '{}');
  } catch {
    return {};
  }
}

function saveHeads(heads: Record<string, RepoHeadState>) {
  kvSet('github_repo_heads', JSON.stringify(heads));
}

function shortMsg(msg?: string): string {
  return (msg ?? '').split('\n')[0].trim().slice(0, 140) || 'Sin mensaje';
}

function workflowStatusToResourceStatus(conclusion?: string | null): 'ok' | 'warning' | 'critical' {
  if (!conclusion || conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped') return 'ok';
  if (conclusion === 'cancelled' || conclusion === 'timed_out' || conclusion === 'action_required') return 'warning';
  return 'critical';
}

function buildRepoResource(opts: {
  fullName: string;
  branch: string;
  isPrivate: boolean;
  language?: string | null;
  pushedAt?: string | null;
  htmlUrl: string;
  homepage?: string | null;
  openIssues?: number;
  headSha?: string;
  headMsg?: string;
  headAuthor?: string;
  headDate?: string;
  workflowName?: string;
  workflowConclusion?: string | null;
  workflowUrl?: string;
}): Resource {
  const wfStatus = workflowStatusToResourceStatus(opts.workflowConclusion);
  const reasons: string[] = [];
  if (wfStatus !== 'ok' && opts.workflowName) {
    reasons.push(`GitHub Actions "${opts.workflowName}": ${opts.workflowConclusion}`);
  }
  const shortSha = opts.headSha ? opts.headSha.slice(0, 7) : '';
  const statusText = wfStatus !== 'ok'
    ? `Actions: ${opts.workflowConclusion}`
    : shortSha ? `${opts.branch} · ${shortSha}` : opts.branch;

  return base({
    id: `github:repo:${opts.fullName}`,
    provider: 'github',
    kind: 'repo',
    name: opts.fullName,
    status: opts.headSha ? wfStatus : 'unknown',
    statusText: opts.headSha ? statusText : 'repositorio vacío',
    reasons,
    plan: opts.isPrivate ? 'Privado' : 'Público',
    dashboardUrl: opts.htmlUrl,
    publicUrl: opts.homepage && /^https?:\/\//i.test(opts.homepage) ? opts.homepage : undefined,
    details: {
      branch: opts.branch,
      language: opts.language ?? undefined,
      pushedAt: opts.pushedAt ?? undefined,
      lastCommitSha: shortSha || undefined,
      lastCommitMsg: opts.headMsg || undefined,
      lastCommitAuthor: opts.headAuthor || undefined,
      lastCommitAt: opts.headDate || undefined,
      openIssues: opts.openIssues,
      workflowName: opts.workflowName,
      workflowConclusion: opts.workflowConclusion ?? undefined,
      workflowUrl: opts.workflowUrl,
    },
  });
}

/** Procesa webhooks de GitHub en tiempo real (push, workflow_run, pull_request, ping). */
export async function handleGithubWebhook(eventType: string, payload: any, deliveryId?: string) {
  if (eventType === 'ping') {
    return { ok: true, event: 'ping', zen: payload?.zen ?? 'pong' };
  }

  const repoFull = payload?.repository?.full_name;
  if (!repoFull) return { ok: true, ignored: 'missing repository' };

  const repoUrl: string = payload.repository?.html_url || `https://github.com/${repoFull}`;
  const defaultBranch: string = payload.repository?.default_branch || 'main';
  const heads = loadHeads();

  if (eventType === 'push') {
    const branch = String(payload.ref || '').replace(/^refs\/heads\//, '') || defaultBranch;
    const afterSha: string = payload.after || '';
    const isDeleted = !!payload.deleted || /^0+$/.test(afterSha);
    if (isDeleted) return { ok: true, ignored: 'branch deleted' };

    const rawCommits: any[] = Array.isArray(payload.commits) ? payload.commits : [];
    const commits: GithubCommitItem[] = rawCommits.slice(0, 10).reverse().map((c) => ({
      sha: String(c.id || '').slice(0, 7),
      message: shortMsg(c.message),
      author: c.author?.name || c.author?.username || payload.pusher?.name,
      url: c.url,
      timestamp: c.timestamp,
    }));
    if (!commits.length && payload.head_commit) {
      commits.push({
        sha: String(payload.head_commit.id || afterSha).slice(0, 7),
        message: shortMsg(payload.head_commit.message),
        author: payload.head_commit.author?.name || payload.pusher?.name,
        url: payload.head_commit.url,
        timestamp: payload.head_commit.timestamp,
      });
    }

    const actor = payload.pusher?.name || payload.sender?.login || commits[0]?.author || 'GitHub';
    const count = rawCommits.length || commits.length || 1;
    const summary = commits[0]?.message || 'Cambios subidos al repositorio';
    const uid = `push:${repoFull}:${afterSha || deliveryId || Date.now()}`;

    const res = insertGithubEvent({
      eventUid: uid,
      repo: repoFull,
      branch,
      eventType: 'push',
      actor,
      actorAvatar: payload.sender?.avatar_url,
      commitSha: afterSha ? afterSha.slice(0, 7) : commits[0]?.sha,
      commitCount: count,
      title: summary,
      commits,
      url: payload.compare || commits[0]?.url || repoUrl,
      source: 'webhook',
      status: 'ok',
      createdAt: payload.head_commit?.timestamp || new Date().toISOString(),
    });

    // Actualizar snapshot del repositorio si es la rama principal (o si aún no existe en BD)
    const existingRes = getResource(`github:repo:${repoFull}`);
    if (branch === defaultBranch || !existingRes) {
      heads[repoFull] = {
        ...heads[repoFull],
        sha: afterSha || heads[repoFull]?.sha,
        pushedAt: new Date().toISOString(),
      };
      saveHeads(heads);
      const updated = finalize(buildRepoResource({
        fullName: repoFull,
        branch,
        isPrivate: !!payload.repository?.private,
        language: payload.repository?.language,
        pushedAt: new Date().toISOString(),
        htmlUrl: repoUrl,
        homepage: payload.repository?.homepage,
        openIssues: payload.repository?.open_issues_count,
        headSha: afterSha || commits[0]?.sha,
        headMsg: summary,
        headAuthor: actor,
        headDate: payload.head_commit?.timestamp || new Date().toISOString(),
      }));
      upsertResource(updated);
    }

    if (res.inserted) {
      await notify({
        level: 'info',
        title: `GitHub · ${repoFull} (${branch})`,
        body: `${actor} subió ${count} cambio(s): ${summary}`,
        resourceId: `github:repo:${repoFull}`,
      });
    }
    pruneGithubEvents(500);
    return { ok: true, recorded: res.inserted, eventUid: uid };
  }

  if (eventType === 'workflow_run' && payload.action === 'completed' && payload.workflow_run) {
    const run = payload.workflow_run;
    const conclusion: string = run.conclusion || 'unknown';
    const status = workflowStatusToResourceStatus(conclusion);
    const branch = run.head_branch || defaultBranch;
    const actor = run.triggering_actor?.login || payload.sender?.login || 'GitHub Actions';
    const uid = `wf:${repoFull}:${run.id}:${conclusion}`;

    if (status !== 'ok') {
      const res = insertGithubEvent({
        eventUid: uid,
        repo: repoFull,
        branch,
        eventType: 'workflow',
        actor,
        actorAvatar: payload.sender?.avatar_url,
        commitSha: run.head_sha ? String(run.head_sha).slice(0, 7) : undefined,
        commitCount: 1,
        title: `Workflow "${run.name}" terminó con estado: ${conclusion}`,
        commits: [],
        url: run.html_url || repoUrl,
        source: 'webhook',
        status,
        createdAt: run.updated_at || new Date().toISOString(),
      });
      if (res.inserted) {
        await notify({
          level: status === 'critical' ? 'critical' : 'warning',
          title: `GitHub Actions · ${repoFull}`,
          body: `${run.name} (${branch}): ${conclusion} · ${actor}`,
          resourceId: `github:repo:${repoFull}`,
        });
      }
    }
    return { ok: true, event: 'workflow_run', conclusion };
  }

  if (eventType === 'pull_request' && ['opened', 'reopened', 'closed'].includes(payload.action) && payload.pull_request) {
    const pr = payload.pull_request;
    const merged = !!pr.merged;
    const actionTxt = merged ? 'mergeó' : payload.action === 'opened' ? 'abrió' : payload.action === 'reopened' ? 'reabrió' : 'cerró';
    const actor = payload.sender?.login || pr.user?.login || 'GitHub';
    const branch = pr.base?.ref || defaultBranch;
    const uid = `pr:${repoFull}:${pr.number}:${merged ? 'merged' : payload.action}:${pr.updated_at}`;

    const res = insertGithubEvent({
      eventUid: uid,
      repo: repoFull,
      branch,
      eventType: 'pull_request',
      actor,
      actorAvatar: payload.sender?.avatar_url,
      commitSha: `#${pr.number}`,
      commitCount: Number(pr.commits ?? 1),
      title: `PR #${pr.number}: ${shortMsg(pr.title)} (${merged ? 'Mergeado' : actionTxt})`,
      commits: [],
      url: pr.html_url || repoUrl,
      source: 'webhook',
      status: 'ok',
      createdAt: pr.updated_at || new Date().toISOString(),
    });
    if (res.inserted && (merged || payload.action === 'opened')) {
      await notify({
        level: 'info',
        title: `GitHub PR #${pr.number} · ${repoFull}`,
        body: `${actor} ${actionTxt}: ${shortMsg(pr.title)}`,
        resourceId: `github:repo:${repoFull}`,
      });
    }
    return { ok: true, recorded: res.inserted, eventUid: uid };
  }

  return { ok: true, ignored: eventType };
}

export const github: Provider = {
  id: 'github',
  label: 'GitHub',
  enabled: () => !!getGithubSettings().token,

  async collect(): Promise<CollectResult> {
    const { token, orgs } = getGithubSettings();
    if (!token) return { provider: 'github', resources: [], errors: [] };

    const resources: Resource[] = [];
    const errors: string[] = [];
    const repoMap = new Map<string, any>();

    // 1) Repositorios del usuario autenticado
    try {
      const list = await ghGet<any[]>(
        '/user/repos?sort=pushed&direction=desc&per_page=100&affiliation=owner,collaborator,organization_member',
        token,
      );
      for (const r of list || []) {
        if (!r.archived && !r.disabled) repoMap.set(r.full_name, r);
      }
    } catch (e) {
      errors.push(`Repos usuario: ${errMsg(e)}`);
    }

    // 2) Repositorios de organizaciones configuradas explícitamente (si hay)
    for (const org of orgs) {
      try {
        const list = await ghGet<any[]>(`/orgs/${encodeURIComponent(org)}/repos?sort=pushed&direction=desc&per_page=100`, token);
        for (const r of list || []) {
          if (!r.archived && !r.disabled) repoMap.set(r.full_name, r);
        }
      } catch (e) {
        errors.push(`Org ${org}: ${errMsg(e)}`);
      }
    }

    const repos = [...repoMap.values()]
      .sort((a, b) => new Date(b.pushed_at || 0).getTime() - new Date(a.pushed_at || 0).getTime())
      .slice(0, 60);

    const heads = loadHeads();
    const recentCutoff = Date.now() - 24 * 3600_000;

    await mapLimit(repos, 5, async (repo) => {
      const fullName: string = repo.full_name;
      const branch: string = repo.default_branch || 'main';
      const prev = heads[fullName];
      const existing = getResource(`github:repo:${fullName}`);
      const pushedMs = repo.pushed_at ? new Date(repo.pushed_at).getTime() : 0;

      // Si no cambió pushed_at y ya tenemos snapshot guardado, evitar consultas innecesarias
      if (prev?.sha && prev.pushedAt === repo.pushed_at && existing && pushedMs < recentCutoff) {
        resources.push(existing);
        return;
      }

      let headSha = prev?.sha;
      let headMsg = existing?.details?.lastCommitMsg as string | undefined;
      let headAuthor = existing?.details?.lastCommitAuthor as string | undefined;
      let headDate = existing?.details?.lastCommitAt as string | undefined;

      // Consultar últimos commits cuando es nuevo o cambió pushed_at
      if (!prev?.sha || prev.pushedAt !== repo.pushed_at) {
        try {
          const commits = await ghGet<any[]>(
            `/repos/${fullName}/commits?sha=${encodeURIComponent(branch)}&per_page=6`,
            token,
          );
          if (Array.isArray(commits) && commits.length) {
            const head = commits[0];
            headSha = head.sha;
            headMsg = shortMsg(head.commit?.message);
            headAuthor = head.author?.login || head.commit?.author?.name || repo.owner?.login || 'GitHub';
            headDate = head.commit?.author?.date || repo.pushed_at;

            if (prev?.sha && prev.sha !== head.sha) {
              // Recolectar los commits nuevos desde el último SHA conocido
              const newList: GithubCommitItem[] = [];
              for (const c of commits) {
                if (c.sha === prev.sha) break;
                newList.push({
                  sha: String(c.sha).slice(0, 7),
                  message: shortMsg(c.commit?.message),
                  author: c.author?.login || c.commit?.author?.name,
                  url: c.html_url,
                  timestamp: c.commit?.author?.date,
                });
              }
              const uid = `push:${fullName}:${head.sha}`;
              const ins = insertGithubEvent({
                eventUid: uid,
                repo: fullName,
                branch,
                eventType: 'push',
                actor: headAuthor,
                actorAvatar: head.author?.avatar_url,
                commitSha: head.sha.slice(0, 7),
                commitCount: newList.length || 1,
                title: headMsg,
                commits: newList,
                url: head.html_url || repo.html_url,
                source: 'api',
                status: 'ok',
                createdAt: headDate || new Date().toISOString(),
              });
              if (ins.inserted) {
                await notify({
                  level: 'info',
                  title: `GitHub · ${fullName} (${branch})`,
                  body: `${headAuthor} subió ${newList.length || 1} cambio(s): ${headMsg}`,
                  resourceId: `github:repo:${fullName}`,
                });
              }
            } else if (!prev?.sha) {
              // Descubrimiento inicial: guardar último commit como histórico (ya leído) sin saturar con notificaciones
              insertGithubEvent({
                eventUid: `push:${fullName}:${head.sha}`,
                repo: fullName,
                branch,
                eventType: 'push',
                actor: headAuthor,
                actorAvatar: head.author?.avatar_url,
                commitSha: head.sha.slice(0, 7),
                commitCount: 1,
                title: headMsg,
                commits: [{
                  sha: head.sha.slice(0, 7),
                  message: headMsg,
                  author: headAuthor,
                  url: head.html_url,
                  timestamp: headDate,
                }],
                url: head.html_url || repo.html_url,
                source: 'api',
                status: 'ok',
                createdAt: headDate || new Date().toISOString(),
                markReadBy: 'histórico',
              });
            }
          }
        } catch (e) {
          // 409 = repositorio vacío sin commits aún
          if (!(e instanceof HttpError && (e.status === 409 || e.status === 404))) {
            errors.push(`${fullName} commits: ${errMsg(e).slice(0, 80)}`);
          }
        }
      }

      // Consultar último workflow de GitHub Actions (si hay actividad reciente o es nuevo)
      let workflowName = existing?.details?.workflowName as string | undefined;
      let workflowConclusion = existing?.details?.workflowConclusion as string | undefined;
      let workflowUrl = existing?.details?.workflowUrl as string | undefined;
      let workflowId = prev?.workflowId;

      if (!prev || prev.pushedAt !== repo.pushed_at || pushedMs >= recentCutoff) {
        try {
          const runs = await ghGet<{ workflow_runs?: any[] }>(`/repos/${fullName}/actions/runs?per_page=1`, token);
          const lastRun = runs?.workflow_runs?.[0];
          if (lastRun && lastRun.status === 'completed') {
            workflowName = lastRun.name;
            workflowConclusion = lastRun.conclusion;
            workflowUrl = lastRun.html_url;
            workflowId = lastRun.id;
            const wfStatus = workflowStatusToResourceStatus(lastRun.conclusion);
            if (wfStatus !== 'ok' && prev?.workflowId !== lastRun.id && prev?.sha) {
              const uid = `wf:${fullName}:${lastRun.id}:${lastRun.conclusion}`;
              const ins = insertGithubEvent({
                eventUid: uid,
                repo: fullName,
                branch: lastRun.head_branch || branch,
                eventType: 'workflow',
                actor: lastRun.triggering_actor?.login || 'GitHub Actions',
                commitSha: lastRun.head_sha ? String(lastRun.head_sha).slice(0, 7) : undefined,
                commitCount: 1,
                title: `Workflow "${lastRun.name}" terminó: ${lastRun.conclusion}`,
                commits: [],
                url: lastRun.html_url || repo.html_url,
                source: 'api',
                status: wfStatus,
                createdAt: lastRun.updated_at || new Date().toISOString(),
              });
              if (ins.inserted) {
                await notify({
                  level: wfStatus === 'critical' ? 'critical' : 'warning',
                  title: `GitHub Actions · ${fullName}`,
                  body: `${lastRun.name} (${lastRun.head_branch || branch}): ${lastRun.conclusion}`,
                  resourceId: `github:repo:${fullName}`,
                });
              }
            }
          }
        } catch {
          /* Actions opcional */
        }
      }

      heads[fullName] = {
        sha: headSha,
        pushedAt: repo.pushed_at,
        workflowId,
        workflowStatus: workflowConclusion,
      };

      resources.push(buildRepoResource({
        fullName,
        branch,
        isPrivate: !!repo.private,
        language: repo.language,
        pushedAt: repo.pushed_at,
        htmlUrl: repo.html_url,
        homepage: repo.homepage,
        openIssues: repo.open_issues_count,
        headSha,
        headMsg,
        headAuthor,
        headDate,
        workflowName,
        workflowConclusion,
        workflowUrl,
      }));
    });

    saveHeads(heads);
    pruneGithubEvents(500);
    return { provider: 'github', resources, errors };
  },
};
