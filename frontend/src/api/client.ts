// -*- coding: utf-8 -*-
/**
 * JPS Refine Studio API クライアント
 */
import {
  WorkspaceMeta,
  DashboardStats,
  JobProgress,
  PaginatedRecordsResponse,
  ReviewMetrics,
  FacetsResponse,
  RuleImpactResponse,
  QueryExpandResponse,
  FetchParams,
  FetchPreset,
  ClusterItem,
  AboutClustersRecalcResponse,
  TypeStatsItem,
  SuffixClusterItem,
  NgramRankingsResponse,
  MetadataFacetStatsResponse,
  RdfTypeCatalogItem,
  RdfTypeSampleItem,
  PrismaReportResponse,
  ExportBundleResponse
} from '../types/api';

const BASE_URL = '/api';

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${url}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {})
    },
    ...options
  });
  if (!res.ok) {
    let errText = res.statusText;
    try {
      const errJson = await res.json();
      errText = errJson.detail || JSON.stringify(errJson);
    } catch {
      // fallback
    }
    throw new Error(errText);
  }
  return res.json();
}

export const api = {
  // ワークスペース
  getWorkspaces: () => fetchJson<WorkspaceMeta[]>('/workspaces'),
  getWorkspace: (id: string) => fetchJson<WorkspaceMeta>(`/workspaces/${id}`),
  createWorkspace: (data: { id: string; name: string; description?: string; research_theme?: string; clone_from?: string | null }) =>
    fetchJson<WorkspaceMeta>('/workspaces', { method: 'POST', body: JSON.stringify(data) }),
  deleteWorkspace: (id: string) => fetchJson<{ message: string }>(`/workspaces/${id}`, { method: 'DELETE' }),
  importWorkspacePackage: async (file: File, wsId?: string, name?: string): Promise<WorkspaceMeta> => {
    const formData = new FormData();
    formData.append('file', file);
    if (wsId && wsId.trim()) formData.append('ws_id', wsId.trim());
    if (name && name.trim()) formData.append('name', name.trim());
    const res = await fetch(`${BASE_URL}/workspaces/import`, {
      method: 'POST',
      body: formData
    });
    if (!res.ok) {
      let errText = res.statusText;
      try {
        const errJson = await res.json();
        errText = errJson.detail || JSON.stringify(errJson);
      } catch {
        // fallback
      }
      throw new Error(errText);
    }
    return res.json();
  },
  getDashboardStats: (id: string) => fetchJson<DashboardStats>(`/workspaces/${id}/dashboard`),
  getSnapshots: (id: string) => fetchJson<any[]>(`/workspaces/${id}/snapshots`),
  createSnapshot: (id: string, name: string, description?: string) =>
    fetchJson<any>(`/workspaces/${id}/snapshots`, { method: 'POST', body: JSON.stringify({ name, description }) }),
  restoreSnapshot: (id: string, snapId: string) =>
    fetchJson<any>(`/workspaces/${id}/snapshots/${snapId}/restore`, { method: 'POST' }),

  // ジョブ制御
  getJobs: (workspaceId?: string) =>
    fetchJson<JobProgress[]>(`/jobs${workspaceId ? `?workspace_id=${workspaceId}` : ''}`),
  getJob: (jobId: string) => fetchJson<JobProgress>(`/jobs/${jobId}`),
  stopJob: (jobId: string) => fetchJson<{ message: string }>(`/jobs/${jobId}/stop`, { method: 'POST' }),

  // レコード & 査読ポータル
  getRecords: (wsId: string, params: {
    page?: number;
    page_size?: number;
    filter_status?: string;
    search_query?: string;
    stage?: string;
    target_type?: string;
    provider?: string;
    year_from?: number;
    year_to?: number;
    has_image?: boolean;
    creator?: string;
    filter_source?: string;
  }) => {
    const q = new URLSearchParams();
    if (params.page) q.set('page', params.page.toString());
    if (params.page_size) q.set('page_size', params.page_size.toString());
    if (params.filter_status) q.set('filter_status', params.filter_status);
    if (params.search_query) q.set('search_query', params.search_query);
    if (params.stage) q.set('stage', params.stage);
    if (params.target_type) q.set('target_type', params.target_type);
    if (params.provider) q.set('provider', params.provider);
    if (params.year_from !== undefined) q.set('year_from', params.year_from.toString());
    if (params.year_to !== undefined) q.set('year_to', params.year_to.toString());
    if (params.has_image !== undefined) q.set('has_image', params.has_image.toString());
    if (params.creator) q.set('creator', params.creator);
    if (params.filter_source) q.set('filter_source', params.filter_source);
    return fetchJson<PaginatedRecordsResponse>(`/workspaces/${wsId}/records?${q.toString()}`);
  },
  getReviewMetrics: (wsId: string) => fetchJson<ReviewMetrics>(`/workspaces/${wsId}/records/metrics`),
  getFacets: (wsId: string) => fetchJson<FacetsResponse>(`/workspaces/${wsId}/records/facets`),
  updateDecision: (wsId: string, recordId: string, human_decision: string | null) =>
    fetchJson<{ message: string }>(`/workspaces/${wsId}/records/decision`, {
      method: 'POST',
      body: JSON.stringify({ record_id: recordId, human_decision })
    }),
  exportVerified: (wsId: string) =>
    fetchJson<{ message: string; count: number }>(`/workspaces/${wsId}/records/export-verified`, { method: 'POST' }),
  getPrismaReport: (wsId: string) =>
    fetchJson<PrismaReportResponse>(`/workspaces/${wsId}/records/prisma`),
  exportBundle: (wsId: string, syncToViewer: boolean = false) =>
    fetchJson<ExportBundleResponse>(`/workspaces/${wsId}/records/export-bundle`, {
      method: 'POST',
      body: JSON.stringify({ sync_to_viewer: syncToViewer })
    }),
  getExportDownloadUrl: (wsId: string, artifact: string) =>
    `${BASE_URL}/workspaces/${wsId}/records/export-download/${artifact}`,

  // ルール管理 & クラスタリング
  getTypeRules: (wsId: string) =>
    fetchJson<{
      rules: { NG: string[]; OK: string[] };
      stats: TypeStatsItem[];
      summary?: { total_records: number; excluded_records: number; remaining_records: number };
    }>(`/workspaces/${wsId}/rules/type`),
  getTypeSummary: (wsId: string, NG: string[]) =>
    fetchJson<{ total_records: number; excluded_records: number; remaining_records: number }>(
      `/workspaces/${wsId}/rules/type/summary`,
      {
        method: 'POST',
        body: JSON.stringify({ NG, OK: [] })
      }
    ),
  saveTypeRules: (wsId: string, NG: string[], OK: string[] = []) =>
    fetchJson<{ message: string }>(`/workspaces/${wsId}/rules/type`, {
      method: 'PUT',
      body: JSON.stringify({ NG, OK })
    }),
  getAboutRules: (wsId: string) => fetchJson<Record<string, string>>(`/workspaces/${wsId}/rules/about`),
  saveAboutRules: (wsId: string, rules: Record<string, string>) =>
    fetchJson<{ message: string }>(`/workspaces/${wsId}/rules/about`, {
      method: 'PUT',
      body: JSON.stringify({ rules })
    }),
  getAboutClusters: (wsId: string) => fetchJson<ClusterItem[]>(`/workspaces/${wsId}/rules/about/clusters`),
  recalcAboutClusters: (wsId: string, ngTerms: string[], excludeNgramNg: boolean = false) =>
    fetchJson<AboutClustersRecalcResponse>(`/workspaces/${wsId}/rules/about/clusters`, {
      method: 'POST',
      body: JSON.stringify({ ng_terms: ngTerms, exclude_ngram_ng: excludeNgramNg })
    }),
  getNgramRules: (wsId: string) => fetchJson<Record<string, string>>(`/workspaces/${wsId}/rules/ngram`),
  saveNgramRules: (wsId: string, rules: Record<string, string>) =>
    fetchJson<{ message: string }>(`/workspaces/${wsId}/rules/ngram`, {
      method: 'PUT',
      body: JSON.stringify({ rules })
    }),
  getNgramRankings: (wsId: string) =>
    fetchJson<NgramRankingsResponse>(`/workspaces/${wsId}/rules/ngram/rankings`),
  recalcNgramRankings: (
    wsId: string,
    ngTerms: string[],
    minN: number = 2,
    maxN: number = 9,
    filterNoise: boolean = true,
    dedupeSubphrases: boolean = true
  ) =>
    fetchJson<NgramRankingsResponse>(`/workspaces/${wsId}/rules/ngram/rankings`, {
      method: 'POST',
      body: JSON.stringify({
        ng_terms: ngTerms,
        min_n: minN,
        max_n: maxN,
        filter_noise: filterNoise,
        dedupe_subphrases: dedupeSubphrases
      })
    }),
  getFacetRules: (wsId: string) => fetchJson<Record<string, string>>(`/workspaces/${wsId}/rules/facet`),
  saveFacetRules: (wsId: string, rules: Record<string, string>) =>
    fetchJson<{ message: string }>(`/workspaces/${wsId}/rules/facet`, {
      method: 'PUT',
      body: JSON.stringify({ rules })
    }),
  getFacetStats: (wsId: string) =>
    fetchJson<MetadataFacetStatsResponse>(`/workspaces/${wsId}/rules/facet/stats`),
  recalcFacetStats: (
    wsId: string,
    ngRules: string[],
    excludeAboutNg: boolean = true,
    excludeNgramNg: boolean = true
  ) =>
    fetchJson<MetadataFacetStatsResponse>(`/workspaces/${wsId}/rules/facet/stats`, {
      method: 'POST',
      body: JSON.stringify({
        ng_rules: ngRules,
        exclude_about_ng: excludeAboutNg,
        exclude_ngram_ng: excludeNgramNg
      })
    }),

  // ★ ルール影響レコード完全一覧 (ページネーション & 衝突警告)
  queryImpactRecords: (wsId: string, body: {
    rule_type: string;
    rule_value: string;
    rule_action?: string;
    page?: number;
    page_size?: number;
    search_query?: string;
    warning_only?: boolean;
  }) => fetchJson<RuleImpactResponse>(`/workspaces/${wsId}/rules/impact-records`, {
    method: 'POST',
    body: JSON.stringify(body)
  }),

  // ルール適用
  applyRules: (wsId: string) =>
    fetchJson<{ job_id: string; message: string }>(`/workspaces/${wsId}/rules/apply`, { method: 'POST' }),

  // SPARQL取得 & LLM
  getFetchParams: (wsId: string) =>
    fetchJson<FetchParams | null>(`/workspaces/${wsId}/fetch/params`),
  saveFetchParams: (wsId: string, params: FetchParams) =>
    fetchJson<FetchParams>(`/workspaces/${wsId}/fetch/params`, { method: 'POST', body: JSON.stringify(params) }),
  getFetchPresets: () =>
    fetchJson<FetchPreset[]>('/fetch/presets'),
  saveFetchPreset: (data: { name: string; description?: string; params: FetchParams }) =>
    fetchJson<FetchPreset>('/fetch/presets', { method: 'POST', body: JSON.stringify(data) }),
  deleteFetchPreset: (presetId: string) =>
    fetchJson<{ message: string }>(`/fetch/presets/${presetId}`, { method: 'DELETE' }),
  getTypeCatalog: (forceRefresh: boolean = false) =>
    fetchJson<RdfTypeCatalogItem[]>(`/fetch/types/catalog${forceRefresh ? '?force_refresh=true' : ''}`),
  getTypeSamples: (typeUri: string, limit: number = 20) =>
    fetchJson<RdfTypeSampleItem[]>(`/fetch/types/samples?type_uri=${encodeURIComponent(typeUri)}&limit=${limit}`),

  expandQuery: (wsId: string, data: { theme: string; existing_keywords?: string[]; provider?: string; api_base?: string; api_key?: string; model?: string }) =>
    fetchJson<QueryExpandResponse>(`/workspaces/${wsId}/fetch/expand-query`, { method: 'POST', body: JSON.stringify(data) }),
  startFetch: (wsId: string, data: {
    theme?: string;
    keywords: string[];
    ndc_codes?: string[];
    exclude_ndc_codes?: string[];
    blacklist_rdf_types?: string[];
    data_entities_only?: boolean;
    title_regex?: string;
    desc_regex?: string;
    domain_definition?: string;
    batch_size?: number;
    resume?: boolean;
  }) => fetchJson<{ job_id: string; message: string }>(`/workspaces/${wsId}/fetch/start`, { method: 'POST', body: JSON.stringify(data) }),
  startLlm: (wsId: string, data: {
    domain_definition: string;
    provider?: string;
    api_base?: string;
    api_key?: string;
    model?: string;
    max_workers?: number;
    limit?: number;
    stage2?: boolean;
  }) => fetchJson<{ job_id: string; message: string }>(`/workspaces/${wsId}/llm/start`, { method: 'POST', body: JSON.stringify(data) }),

  // NDC SPARQL 解決
  resolveNdcBatch: (ndc_numbers: string[]) =>
    fetchJson<Record<string, { label: string; is_exact: boolean; parent_code: string }>>('/ndc/resolve-batch', {
      method: 'POST',
      body: JSON.stringify({ ndc_numbers })
    })
};
