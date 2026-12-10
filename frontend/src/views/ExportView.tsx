import React, { useState, useEffect } from 'react';
import { DashboardStats, WorkspaceMeta, PrismaReportResponse, ExportBundleResponse } from '../types/api';
import { api } from '../api/client';
import {
  Download,
  CheckCircle2,
  FileText,
  Database,
  RefreshCw,
  AlertCircle,
  FolderArchive,
  Layers,
  FileSpreadsheet,
  Package
} from 'lucide-react';

interface ExportViewProps {
  workspaceId: string;
}

export const ExportView: React.FC<ExportViewProps> = ({ workspaceId }) => {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceMeta | null>(null);
  const [prisma, setPrisma] = useState<PrismaReportResponse | null>(null);
  const [bundleResult, setBundleResult] = useState<ExportBundleResponse | null>(null);
  const [syncToViewer, setSyncToViewer] = useState(false);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultMessage, setResultMessage] = useState<string | null>(null);

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const [s, w, p] = await Promise.all([
        api.getDashboardStats(workspaceId),
        api.getWorkspace(workspaceId),
        api.getPrismaReport(workspaceId).catch(() => null)
      ]);
      setStats(s);
      setWorkspace(w);
      setPrisma(p);
    } catch (err: any) {
      setError(err.message || 'データ読み込みに失敗しました');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setBundleResult(null);
    setResultMessage(null);
    loadData();
  }, [workspaceId]);

  const handleExportBundle = async () => {
    try {
      setExporting(true);
      setError(null);
      setResultMessage(null);
      const res = await api.exportBundle(workspaceId, syncToViewer);
      setBundleResult(res);
      setResultMessage(res.message);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'エクスポートに失敗しました');
    } finally {
      setExporting(false);
    }
  };

  const prismaStats = prisma?.stats;

  return (
    <div className="space-y-6">
      {/* 画面ヘッダー */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 text-sm text-slate-500 mb-1">
            <span className="font-semibold text-slate-700">Step 5</span>
            <span>•</span>
            <span>データセット確定 ＆ 学術監査パッケージ</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">確定データセットのエクスポート</h1>
          <p className="text-sm text-slate-600 mt-1">
            多段階クレンジングおよび専門家査読を経た確定メタデータ、完全監査証跡CSV、PRISMA 2020 フローレポート、ビューア用JSONを一括出力します。
          </p>
        </div>

        <button
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center px-3 py-2 border border-slate-300 rounded-md shadow-sm text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
          状態更新
        </button>
      </div>

      {error && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg flex items-center space-x-2 text-rose-700 text-sm">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {resultMessage && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center space-x-2 text-emerald-700 text-sm">
          <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
          <span>{resultMessage}</span>
        </div>
      )}

      {/* サマリーカード */}
      {stats && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm flex items-center space-x-4">
            <div className="p-3 bg-emerald-50 text-emerald-700 rounded-lg">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div>
              <div className="text-xs text-slate-500 font-medium">確定合格レコード数</div>
              <div className="text-2xl font-bold text-emerald-700">
                {stats.step5_export_ready.toLocaleString()} 件
              </div>
              <div className="text-xs text-slate-400 mt-0.5">エクスポート対象 ({workspace?.name || workspaceId})</div>
            </div>
          </div>

          <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm flex items-center space-x-4">
            <div className="p-3 bg-blue-50 text-blue-700 rounded-lg">
              <Layers className="w-8 h-8" />
            </div>
            <div>
              <div className="text-xs text-slate-500 font-medium">専門家査読完了数</div>
              <div className="text-2xl font-bold text-slate-800">
                {stats.step4_human_reviewed.toLocaleString()} 件
              </div>
              <div className="text-xs text-slate-400 mt-0.5">手動判定・確認済み</div>
            </div>
          </div>

          <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-sm flex items-center space-x-4">
            <div className="p-3 bg-slate-100 text-slate-600 rounded-lg">
              <Database className="w-8 h-8" />
            </div>
            <div>
              <div className="text-xs text-slate-500 font-medium">母集団メタデータ総数</div>
              <div className="text-2xl font-bold text-slate-800">
                {stats.total_records.toLocaleString()} 件
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                採択率: {stats.total_records > 0 ? ((stats.step5_export_ready / stats.total_records) * 100).toFixed(1) : 0}%
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PRISMA 2020 絞り込みサマリー */}
      {prismaStats && prismaStats.total_records > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-4">
          <h2 className="text-base font-bold text-slate-800">PRISMA 2020 段階別絞り込み集計</h2>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-slate-500">初期同定 (SPARQL)</div>
              <div className="text-lg font-bold font-mono text-slate-900">{prismaStats.total_records.toLocaleString()}</div>
            </div>
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-slate-500">Type 除外</div>
              <div className="text-lg font-bold font-mono text-rose-700">-{prismaStats.type_discarded.toLocaleString()}</div>
            </div>
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-slate-500">ルール合格 / 除外</div>
              <div className="text-lg font-bold font-mono text-slate-800">
                {prismaStats.rule_ok.toLocaleString()} / {prismaStats.rule_ng.toLocaleString()}
              </div>
            </div>
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-slate-500">LLM 評価済</div>
              <div className="text-lg font-bold font-mono text-slate-800">{prismaStats.llm_evaluated_total.toLocaleString()}</div>
            </div>
            <div className="p-3 bg-emerald-50 rounded-lg border border-emerald-200">
              <div className="text-emerald-700 font-semibold">最終採択</div>
              <div className="text-lg font-bold font-mono text-emerald-700">{prismaStats.final_adopted.toLocaleString()}</div>
            </div>
          </div>

          {prismaStats.top_drop_reasons && prismaStats.top_drop_reasons.length > 0 && (
            <div className="pt-2">
              <div className="text-xs font-semibold text-slate-600 mb-2">主な除外理由ランキング（上位）</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 text-xs">
                {prismaStats.top_drop_reasons.slice(0, 6).map(([reason, cnt], i) => (
                  <div key={i} className="flex items-center justify-between px-3 py-1.5 bg-slate-50 rounded border border-slate-100">
                    <span className="truncate text-slate-700">{i + 1}. {reason}</span>
                    <span className="font-mono font-semibold text-slate-600 ml-2">{cnt.toLocaleString()} 件</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* エクスポート実行カード */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-6">
        <div className="border-b border-slate-100 pb-4">
          <h2 className="text-lg font-bold text-slate-800">確定データセット ＆ 学術監査パッケージの一括出力</h2>
          <p className="text-xs text-slate-500 mt-1">
            DuckDB の最新判定結果から、確定 JSONL・完全監査証跡 CSV・PRISMA 2020 レポート・ビューア用 JSON を一括生成します。
          </p>
        </div>

        <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 space-y-3">
          <div className="font-semibold text-slate-700 text-sm flex items-center">
            <FileText className="w-4 h-4 mr-2 text-slate-700" />
            出力成果物一覧（ワークスペース実パス）
          </div>
          <div className="text-xs text-slate-600 space-y-1.5 pl-6 font-mono">
            <p>• data/workspaces/{workspaceId}/data/human_verified_cleaned.jsonl : 確定合格メタデータ (JSONL)</p>
            <p>• data/workspaces/{workspaceId}/data/complete_audit_trail.csv : 母集団全件の完全監査証跡 (CSV)</p>
            <p>• data/workspaces/{workspaceId}/data/prisma_flow_summary.json &amp; prisma_flow_report.md : PRISMA 2020 フローレポート</p>
            <p>• data/workspaces/{workspaceId}/exports/scores_data.json : 検索ビューア用構造化データ (JSON)</p>
            <p>• data/workspaces/{workspaceId}/data/metadata_store.duckdb : 完全DuckDBデータベース原本</p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={syncToViewer}
              onChange={(e) => setSyncToViewer(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            公開検索ビューア（<code>02_search_viewer/scores_data.json</code>）へも同時反映する
          </label>

          <button
            onClick={handleExportBundle}
            disabled={exporting}
            className="inline-flex items-center px-6 py-2.5 border border-transparent rounded-lg shadow-sm text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 transition-colors"
          >
            <Download className="w-4 h-4 mr-2" />
            {exporting ? '一括エクスポート中...' : '監査パッケージ＆確定データを一括出力'}
          </button>
        </div>

        {/* 成果物ダウンロードリンク群 */}
        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div className="text-xs font-semibold text-slate-700">成果物・共有パッケージのダウンロード</div>
          <div className="flex flex-wrap gap-2">
            <a
              href={api.getExportDownloadUrl(workspaceId, 'verified_jsonl')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg"
            >
              <FileText className="w-3.5 h-3.5" />
              確定 JSONL
            </a>
            <a
              href={api.getExportDownloadUrl(workspaceId, 'audit_csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              完全監査証跡 CSV
            </a>
            <a
              href={api.getExportDownloadUrl(workspaceId, 'prisma_md')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg"
            >
              <FileText className="w-3.5 h-3.5" />
              PRISMA レポート (MD)
            </a>
            <a
              href={api.getExportDownloadUrl(workspaceId, 'scores_json')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg"
            >
              <Database className="w-3.5 h-3.5" />
              ビューア用 JSON
            </a>
            <a
              href={api.getExportDownloadUrl(workspaceId, 'package_recipe_zip')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 border border-slate-300 hover:bg-slate-200 text-slate-800 rounded-lg"
            >
              <Package className="w-3.5 h-3.5" />
              軽量レシピ ZIP
            </a>
            <a
              href={api.getExportDownloadUrl(workspaceId, 'package_full_zip')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 border border-slate-300 hover:bg-slate-200 text-slate-800 rounded-lg"
            >
              <FolderArchive className="w-3.5 h-3.5" />
              完全アーカイブ ZIP
            </a>
          </div>
          {bundleResult && (
            <p className="text-xs text-slate-500">
              直近出力: 確定 {bundleResult.verified_count.toLocaleString()} 件 / 監査証跡 {bundleResult.audit_count.toLocaleString()} 件 / ビューア {bundleResult.viewer_count.toLocaleString()} 件
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
