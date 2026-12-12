import React, { useState, useEffect } from 'react';
import { TypeStatsItem, JobProgress } from '../types/api';
import { api } from '../api/client';
import { RuleImpactDrawer } from '../components/RuleImpactDrawer';
import { 
  Filter, 
  Save, 
  Play, 
  Search, 
  Eye, 
  CheckSquare, 
  Square, 
  AlertCircle,
  CheckCircle2,
  HelpCircle,
  Layers,
  Loader2
} from 'lucide-react';

interface TypeFilterViewProps {
  workspaceId: string;
  activeJob?: JobProgress | null;
  onJobStarted?: (jobId: string) => void;
}

const getTypeKey = (item: TypeStatsItem): string => {
  return item.type_uri || item.full_uri || item.short_label || '';
};

export const TypeFilterView: React.FC<TypeFilterViewProps> = ({ workspaceId, activeJob, onJobStarted }) => {
  const [stats, setStats] = useState<TypeStatsItem[]>([]);
  const [summary, setSummary] = useState<{ total_records: number; excluded_records: number; remaining_records: number } | null>(null);
  const [excludedTypes, setExcludedTypes] = useState<string[]>([]);
  const [originalExcluded, setOriginalExcluded] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [displayMode, setDisplayMode] = useState<'all' | 'undecided' | 'excluded_only'>('all');

  const isJobRunning = !!activeJob && (activeJob.status === 'RUNNING' || activeJob.status === 'PENDING');

  // インパクトドロワー用
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRuleValue, setDrawerRuleValue] = useState('');
  const [drawerRuleLabel, setDrawerRuleLabel] = useState('');

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getTypeRules(workspaceId);
      setStats(res.stats || []);
      setSummary(res.summary || null);
      setExcludedTypes(res.rules?.NG || []);
      setOriginalExcluded(res.rules?.NG || []);
    } catch (err: any) {
      setError(err.message || 'データ種別の取得に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [workspaceId]);

  // 除外種別の変更時にユニーク資料件数ベースの正確なサマリーをリアルタイム再計算（二重計上防止）
  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.getTypeSummary(workspaceId, excludedTypes);
        if (!cancelled) setSummary(res);
      } catch {
        // フォールバックはそのまま維持
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [excludedTypes, loading, workspaceId]);

  const hasChanges = JSON.stringify(excludedTypes.slice().sort()) !== JSON.stringify(originalExcluded.slice().sort());

  const isItemExcluded = (item: TypeStatsItem): boolean => {
    const key = getTypeKey(item);
    return (
      excludedTypes.includes(key) ||
      (!!item.short_label && excludedTypes.includes(item.short_label)) ||
      (!!item.full_uri && excludedTypes.includes(item.full_uri))
    );
  };

  const handleToggle = (item: TypeStatsItem) => {
    const key = getTypeKey(item);
    if (isItemExcluded(item)) {
      const candidates = new Set([key, item.short_label, item.full_uri].filter(Boolean));
      setExcludedTypes(excludedTypes.filter(u => !candidates.has(u)));
    } else if (key) {
      setExcludedTypes([...excludedTypes, key]);
    }
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setError(null);
      setNotice(null);
      await api.saveTypeRules(workspaceId, excludedTypes, []);
      setOriginalExcluded(excludedTypes);
      setNotice(`Type除外ルール（${excludedTypes.length}種別）を保存しました。データベースへ反映するには「全ルールを一括適用」を実行してください。`);
    } catch (err: any) {
      setError(err.message || 'ルールの保存に失敗しました');
    } finally {
      setSaving(false);
    }
  };

  const handleApplyRules = async () => {
    try {
      setApplying(true);
      setError(null);
      setNotice(null);
      if (hasChanges) {
        await api.saveTypeRules(workspaceId, excludedTypes, []);
        setOriginalExcluded(excludedTypes);
      }
      const res = await api.applyRules(workspaceId);
      if (res?.job_id && onJobStarted) {
        onJobStarted(res.job_id);
      }
    } catch (err: any) {
      setError(err.message || 'ルールの適用ジョブ開始に失敗しました');
    } finally {
      setApplying(false);
    }
  };

  const openImpactDrawer = (item: TypeStatsItem) => {
    const key = getTypeKey(item);
    setDrawerRuleValue(key);
    setDrawerRuleLabel(item.short_label || key);
    setDrawerOpen(true);
  };

  const filteredStats = stats.filter(s => {
    const isEx = isItemExcluded(s);
    if (displayMode === 'undecided' && isEx) return false;
    if (displayMode === 'excluded_only' && !isEx) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    const key = getTypeKey(s).toLowerCase();
    const label = (s.short_label || '').toLowerCase();
    return label.includes(q) || key.includes(q);
  });

  const totalRecords = summary ? summary.total_records : stats.reduce((acc, curr) => acc + curr.count, 0);
  const totalExcludedCount = summary
    ? summary.excluded_records
    : stats.filter(s => isItemExcluded(s)).reduce((acc, curr) => acc + curr.count, 0);
  const remainingRecords = summary
    ? summary.remaining_records
    : Math.max(0, totalRecords - totalExcludedCount);

  return (
    <div className="space-y-6">
      {/* 画面ヘッダー */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 text-sm text-slate-500 mb-1">
            <span className="font-semibold text-blue-600">Step 2-A</span>
            <span>•</span>
            <span>ルールベース・フィルタリング</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">データ種別（rdf:type）除外</h1>
          <p className="text-sm text-slate-600 mt-1">
            メタデータに付与されているリソース種別を分析し、対象外の種別を一括除外ルールとして設定します。
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={handleSave}
            disabled={!hasChanges || saving}
            className={`inline-flex items-center px-4 py-2 border rounded-md shadow-sm text-sm font-medium ${
              hasChanges 
                ? 'border-blue-600 text-blue-600 bg-white hover:bg-blue-50' 
                : 'border-slate-300 text-slate-400 bg-slate-50 cursor-not-allowed'
            }`}
          >
            <Save className="w-4 h-4 mr-2" />
            {saving ? '保存中...' : 'ルールを保存'}
          </button>
          <button
            onClick={handleApplyRules}
            disabled={applying || isJobRunning}
            className="inline-flex items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
          >
            {applying || isJobRunning ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Play className="w-4 h-4 mr-2" />
            )}
            {applying
              ? '適用開始...'
              : isJobRunning
              ? `適用実行中 (${Math.round(activeJob?.percentage || 0)}%)`
              : '全ルールを一括適用'}
          </button>
        </div>
      </div>

      {notice && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center space-x-2 text-emerald-800 text-sm">
          <CheckCircle2 className="w-4 h-4 flex-shrink-0 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg flex items-center space-x-2 text-red-700 text-sm">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* サマリーカード */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center space-x-3">
          <div className="p-3 bg-blue-50 text-blue-600 rounded-lg">
            <Layers className="w-6 h-6" />
          </div>
          <div>
            <div className="text-xs text-slate-500 font-medium">検出された種別数</div>
            <div className="text-xl font-bold text-slate-800">{stats.length.toLocaleString()} 種別</div>
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center space-x-3">
          <div className="p-3 bg-red-50 text-red-600 rounded-lg">
            <Filter className="w-6 h-6" />
          </div>
          <div>
            <div className="text-xs text-slate-500 font-medium">除外設定中の種別</div>
            <div className="text-xl font-bold text-red-600">
              {excludedTypes.length} 種別
              <span className="text-xs text-slate-400 ml-2 font-normal">
                (対象 {totalExcludedCount.toLocaleString()} 件)
              </span>
            </div>
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center space-x-3">
          <div className="p-3 bg-slate-50 text-slate-600 rounded-lg">
            <HelpCircle className="w-6 h-6" />
          </div>
          <div>
            <div className="text-xs text-slate-500 font-medium">除外後の推定残存比率</div>
            <div className="text-xl font-bold text-slate-800">
              {totalRecords > 0 
                ? `${Math.round((remainingRecords / totalRecords) * 100)}%` 
                : '0%'}
              <span className="text-xs text-slate-400 ml-2 font-normal">
                ({remainingRecords.toLocaleString()} / {totalRecords.toLocaleString()} 件)
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* メインテーブル領域 */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        {/* テーブルツールバー */}
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center flex-wrap gap-3">
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="種別ラベルまたはURIを検索..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden text-xs">
              {([
                { id: 'all', label: `すべて (${stats.length})` },
                { id: 'undecided', label: `未検討のみ (${stats.filter(s => !isItemExcluded(s)).length})` },
                { id: 'excluded_only', label: `除外済みのみ (${stats.filter(s => isItemExcluded(s)).length})` },
              ] as const).map((opt, idx) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDisplayMode(opt.id)}
                  className={`px-2.5 py-1.5 font-medium transition-colors ${idx > 0 ? 'border-l border-slate-200' : ''} ${
                    displayMode === opt.id
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center space-x-2 text-xs text-slate-500">
            <span>表示件数: {filteredStats.length} / {stats.length} 件</span>
          </div>
        </div>

        {/* テーブル本体 */}
        {loading ? (
          <div className="py-20 text-center text-slate-400">
            <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-blue-500 border-t-transparent mb-2"></div>
            <p>種別統計を分析中...</p>
          </div>
        ) : filteredStats.length === 0 ? (
          <div className="py-16 text-center text-slate-400">
            種別データが見つかりませんでした
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50 sticky top-0 z-10">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-slate-500 w-16">
                    除外
                  </th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-slate-500">
                    種別名 / URI
                  </th>
                  <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-slate-500 w-32">
                    レコード件数
                  </th>
                  <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-slate-500 w-48">
                    全体割合
                  </th>
                  <th scope="col" className="px-4 py-3 text-center text-xs font-semibold text-slate-500 w-28">
                    影響確認
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100">
                {filteredStats.map((item) => {
                  const key = getTypeKey(item);
                  const isExcluded = isItemExcluded(item);
                  const percentage = totalRecords > 0 ? (item.count / totalRecords) * 100 : 0;
                  const sampleTitles = item.sample_titles || item.samples || [];
                  return (
                    <tr 
                      key={key || item.short_label}
                      className={`hover:bg-slate-50 transition-colors ${isExcluded ? 'bg-red-50/40' : ''}`}
                    >
                      <td className="px-4 py-3 whitespace-nowrap text-center">
                        <button
                          type="button"
                          onClick={() => handleToggle(item)}
                          className="text-slate-400 hover:text-blue-600 focus:outline-none"
                        >
                          {isExcluded ? (
                            <CheckSquare className="w-5 h-5 text-red-500" />
                          ) : (
                            <Square className="w-5 h-5 text-slate-300" />
                          )}
                        </button>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col">
                          <span className={`text-sm font-medium ${isExcluded ? 'text-red-700 line-through' : 'text-slate-900'}`}>
                            {item.short_label || key}
                          </span>
                          <span className="text-xs text-slate-400 font-mono truncate max-w-lg">
                            {item.full_uri || item.type_uri || '（URIなし）'}
                          </span>
                          {sampleTitles.length > 0 && (
                            <span className="text-2xs text-slate-400 truncate max-w-md mt-0.5">
                              例: {sampleTitles.join(', ')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-right">
                        <span className="text-sm font-semibold text-slate-700">
                          {item.count.toLocaleString()}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center space-x-2">
                          <div className="flex-1 bg-slate-100 rounded-full h-2 overflow-hidden">
                            <div 
                              className={`h-full rounded-full ${isExcluded ? 'bg-red-400' : 'bg-blue-500'}`}
                              style={{ width: `${Math.min(100, percentage)}%` }}
                            />
                          </div>
                          <span className="text-xs text-slate-500 w-12 text-right">
                            {percentage.toFixed(1)}%
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-center">
                        <button
                          type="button"
                          onClick={() => openImpactDrawer(item)}
                          className="inline-flex items-center px-2 py-1 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 hover:text-blue-600 rounded transition-colors"
                          title="該当する全レコードおよびOK衝突警告を確認"
                        >
                          <Eye className="w-3.5 h-3.5 mr-1" />
                          確認
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 影響レコードドロワー */}
      <RuleImpactDrawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        workspaceId={workspaceId}
        ruleType="type"
        ruleValue={drawerRuleValue}
        ruleLabel={drawerRuleLabel}
      />
    </div>
  );
};
