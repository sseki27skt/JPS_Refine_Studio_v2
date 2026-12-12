// -*- coding: utf-8 -*-
/**
 * JPS Refine Studio フロントエンド TypeScript 型定義
 */

export interface WorkspaceMeta {
  id: string;
  name: string;
  description: string;
  research_theme: string;
  created_at: string;
  updated_at: string;
  disk_size_bytes: number;
  has_raw_metadata: boolean;
  has_duckdb: boolean;
  cloned_from?: string | null;
}

export interface DashboardStats {
  step1_raw: number;
  step2a_type_survivors: number;
  step2b_about_survivors: number;
  step2c_ngram_survivors: number;
  step3_llm_evaluated: number;
  step4_human_reviewed: number;
  step5_export_ready: number;
  total_records: number;
  active_job?: JobProgress | null;
}

export type JobStatusType = 'IDLE' | 'PENDING' | 'RUNNING' | 'COMPLETED' | 'STOPPED' | 'FAILED';

export interface JobProgress {
  job_id: string;
  workspace_id: string;
  type: string;
  stage: string;
  status: JobStatusType;
  current: number;
  total: number;
  percentage: number;
  eta_seconds?: number | null;
  error_message?: string | null;
  started_at?: string | null;
  updated_at?: string | null;
  extra_data?: Record<string, any> | null;
}

export interface RecordItem {
  id: string;
  title: string;
  description: string;
  about_list: string[];
  about_labels?: Record<string, string>;
  type_list: string[];
  provider?: string;
  published_year?: number | null;
  has_image: boolean;
  creator?: string;
  final_decision: 'OK' | 'NG' | 'GREY';
  status: string;
  cur_status: string;
  human_decision?: string | null;
  is_override: boolean;
  is_conflict?: boolean;
  matched_reason?: string;
  primary_reason?: string;
  reasons?: string;
  type_status?: string | null;
  type_reason?: string | null;
  facet_status?: string | null;
  facet_reason?: string | null;
  about_status?: string | null;
  about_reason?: string | null;
  ngram_status?: string | null;
  ngram_reason?: string | null;
  llm_status?: string | null;
  llm_target?: boolean | null;
  llm_reason?: string;
  external_info?: string;
  raw_item?: Record<string, any>;
}

export interface PaginatedRecordsResponse {
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  records: RecordItem[];
}

export interface ReviewMetrics {
  total: number;
  passed_cnt: number;
  reject_cnt: number;
  override_cnt: number;
  null_cnt: number;
}

export interface FacetItem {
  name: string;
  count: number;
}

export interface EraDistributionItem {
  era: string;
  count: number;
}

export interface FacetsResponse {
  top_providers: FacetItem[];
  era_distribution: EraDistributionItem[];
  has_image_count: number;
  no_image_count: number;
}

export interface TypeStatsItem {
  type_uri: string;
  full_uri?: string;
  short_label: string;
  count: number;
  pct: number;
  sample_titles?: string[];
  samples?: string[];
}

export interface ClusterSubItem {
  id: string;
  code?: string;
  name: string;
  label?: string;
  count: number;
  remaining_count?: number;
  keywords: string[];
  sub_clusters?: ClusterSubItem[];
}

export interface ClusterItem {
  cluster_id: string;
  name: string;
  category: string;
  keywords: string[];
  total_count: number;
  remaining_count?: number;
  resolved_label?: string | null;
  sub_clusters?: ClusterSubItem[] | null;
  keyword_labels?: Record<string, string>;
  keyword_counts?: Record<string, number>;
  keyword_remaining_counts?: Record<string, number>;
  keyword_covered_by?: Record<string, string>;
  keyword_aliases?: Record<string, string[]>;
}

export interface AboutClustersSummary {
  active_records: number;
  remaining_records: number;
  excluded_by_about: number;
}

export interface AboutClustersRecalcResponse {
  clusters: ClusterItem[];
  summary: AboutClustersSummary;
}

export interface RuleImpactResponse {
  total_impact_count: number;
  warning_conflict_count: number;
  page: number;
  page_size: number;
  total_pages: number;
  records: RecordItem[];
}

export interface QueryExpandResponse {
  keywords: string[];
  ndc_codes: string[];
  exclude_ndc_codes: string[];
  domain_definition: string;
  title_regex: string;
  desc_regex: string;
  is_fallback?: boolean;
  fallback_reason?: string | null;
  used_model?: string | null;
}

export interface RdfTypeCatalogItem {
  short_label: string;
  full_uri: string;
  count: number;
}

export interface RdfTypeSampleItem {
  id: string;
  uri: string;
  title: string;
  url: string;
}

export interface FetchParams {
  theme?: string;
  keywords: string[];
  ndc_codes: string[];
  exclude_ndc_codes: string[];
  blacklist_rdf_types?: string[];
  data_entities_only?: boolean;
  title_regex?: string | null;
  desc_regex?: string | null;
  domain_definition?: string | null;
  updated_at?: string | null;
}

export interface FetchPreset {
  id: string;
  name: string;
  description?: string;
  params: FetchParams;
  created_at?: string | null;
}

export interface NgramRankItem {
  word: string;
  length?: number;
  count: number;
  remaining_count?: number;
  covered_by?: string | null;
  collapsed_count?: number;
}

export interface NgramRankingsSummary {
  active_titles: number;
  remaining_titles: number;
  excluded_by_ngrams: number;
  collapsed_fragments?: number;
}

export interface SuffixClusterItem {
  cluster_id: string;
  name: string;
  suffix: string;
  total_count: number;
  remaining_count?: number;
  items: NgramRankItem[];
}

export interface NgramRankingsResponse {
  rankings: Record<string, NgramRankItem[]>;
  maximal_phrases?: NgramRankItem[];
  suffix_clusters: SuffixClusterItem[];
  summary?: NgramRankingsSummary;
}

export type FacetAxis =
  | 'category'
  | 'genre'
  | 'source_db'
  | 'provider'
  | 'collection'
  | 'relation_type';

export interface MetadataFacetItem {
  axis: FacetAxis;
  value: string;
  rule_key: string;
  count: number;
  remaining_count: number;
  covered_by?: string | null;
  sub_label?: string;
}

export interface MetadataFacetStatsSummary {
  active_records: number;
  remaining_records: number;
  excluded_by_facets: number;
}

export interface MetadataFacetStatsResponse {
  facets: Record<FacetAxis, MetadataFacetItem[]>;
  summary: MetadataFacetStatsSummary;
}

export interface PrismaFlowStats {
  total_records: number;
  type_discarded: number;
  type_passed: number;
  rule_ok: number;
  rule_ng: number;
  rule_grey: number;
  llm_evaluated_total: number;
  llm_passed: number;
  llm_discarded: number;
  human_override_count: number;
  human_reviewed_count: number;
  final_adopted: number;
  final_discarded: number;
  top_drop_reasons: [string, number][];
}

export interface PrismaReportResponse {
  stats: PrismaFlowStats;
  manifest: Record<string, any>;
  markdown: string;
}

export interface ExportBundleResponse {
  message: string;
  verified_count: number;
  audit_count: number;
  viewer_count: number;
  files: {
    verified_jsonl: string;
    audit_csv: string;
    prisma_json: string;
    prisma_md: string;
    scores_json: string;
    viewer_scores_json?: string | null;
  };
  prisma_stats: PrismaFlowStats;
}

