import React, { useState, useEffect, useMemo, useRef } from 'react';
import { SuffixClusterItem, NgramRankItem, NgramRankingsSummary, JobProgress } from '../types/api';
import { api } from '../api/client';
import { RuleImpactDrawer } from '../components/RuleImpactDrawer';
import { 
  Layers, 
  Save, 
  Play, 
  Search, 
  Eye,
  CheckSquare, 
  MinusSquare,
  Square, 
  AlertCircle,
  Hash,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  Loader2,
  X
} from 'lucide-react';

interface NgramFilterViewProps {
  workspaceId: string;
  activeJob?: JobProgress | null;
  onJobStarted?: (jobId: string) => void;
}

const isNgRule = (val?: string) => val === 'NG' || val === '除外';
const isOkRule = (val?: string) => val === 'OK' || val === '合格';

export const NgramFilterView: React.FC<NgramFilterViewProps> = ({ workspaceId, activeJob, onJobStarted }) => {
  const isJobRunning = !!activeJob && (activeJob.status === 'RUNNING' || activeJob.status === 'PENDING');
  const [activeTab, setActiveTab] = useState<'suffix' | 'all'>('suffix');
  const [rankings, setRankings] = useState<Record<string, NgramRankItem[]>>({});
  const [maximalPhrases, setMaximalPhrases] = useState<NgramRankItem[]>([]);
  const [suffixClusters, setSuffixClusters] = useState<SuffixClusterItem[]>([]);
  const [summary, setSummary] = useState<NgramRankingsSummary | null>(null);
  const [recalculating, setRecalculating] = useState(false);
  const [rules, setRules] = useState<Record<string, string>>({});
  const [originalRules, setOriginalRules] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [suffixSearchQuery, setSuffixSearchQuery] = useState('');
  const [selectedNgramLen, setSelectedNgramLen] = useState<string>('max');
  const [filterNoise, setFilterNoise] = useState<boolean>(true);
  const [dedupeSubphrases, setDedupeSubphrases] = useState<boolean>(true);
  // 表示モード:
  // - 'undecided': 未検討のみ（手動除外・自動除外を非表示）
  // - 'with_manual': 未検討＋手動除外を表示（自動除外のみ非表示）
  // - 'all': すべて表示（手動除外・自動除外もすべて表示）
  // - 'excluded_only': 除外済みのみ表示（手動除外・自動除外を一覧確認・解除）
  const [displayMode, setDisplayMode] = useState<'undecided' | 'with_manual' | 'all' | 'excluded_only'>('undecided');
  const lastFetchedNgKeyRef = useRef<string | null>(null);
  const recalcSeqRef = useRef<number>(0);

  // クラスタの開閉状態
  const [expandedClusters, setExpandedClusters] = useState<Record<string, boolean>>({});

  // インパクトドロワー用
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRuleValue, setDrawerRuleValue] = useState('');
  const [drawerRuleLabel, setDrawerRuleLabel] = useState('');

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const [rulesRes, rankingsRes] = await Promise.all([
        api.getNgramRules(workspaceId),
        api.getNgramRankings(workspaceId)
      ]);
      const loadedRules = rulesRes || {};
      const initialNgSorted = Object.entries(loadedRules)
        .filter(([, v]) => isNgRule(v))
        .map(([k]) => k)
        .sort((a, b) => a.length - b.length || a.localeCompare(b));
      lastFetchedNgKeyRef.current = JSON.stringify({
        ng: initialNgSorted,
        fn: filterNoise,
        ds: dedupeSubphrases,
      });
      setRules(loadedRules);
      setOriginalRules(loadedRules);
      setRankings(rankingsRes.rankings || {});
      setMaximalPhrases(rankingsRes.maximal_phrases || []);
      setSuffixClusters(rankingsRes.suffix_clusters || []);
      setSummary(rankingsRes.summary || null);
    } catch (err: any) {
      setError(err.message || 'N-gram情報の取得に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [workspaceId]);

  const hasChanges = JSON.stringify(rules) !== JSON.stringify(originalRules);

  // 現在有効な NG ルール一覧を短い順（影響範囲が広い順）にソート
  const activeNgTermsSorted = useMemo(
    () =>
      Object.entries(rules)
        .filter(([, v]) => isNgRule(v))
        .map(([k]) => k)
        .sort((a, b) => a.length - b.length || a.localeCompare(b)),
    [rules]
  );

  const activeNgKey = useMemo(
    () => JSON.stringify({ ng: activeNgTermsSorted, fn: filterNoise, ds: dedupeSubphrases }),
    [activeNgTermsSorted, filterNoise, dedupeSubphrases]
  );

  // NG ルール・ノイズフィルタ・最長集約変更時にバックエンドへ残存件数をリアルタイム再集計
  useEffect(() => {
    if (loading || lastFetchedNgKeyRef.current === null) return;
    if (activeNgKey === lastFetchedNgKeyRef.current) return;

    const timer = window.setTimeout(async () => {
      const seq = ++recalcSeqRef.current;
      try {
        setRecalculating(true);
        const res = await api.recalcNgramRankings(
          workspaceId,
          activeNgTermsSorted,
          2,
          9,
          filterNoise,
          dedupeSubphrases
        );
        if (seq !== recalcSeqRef.current) return;
        lastFetchedNgKeyRef.current = activeNgKey;
        setRankings(res.rankings || {});
        setMaximalPhrases(res.maximal_phrases || []);
        setSuffixClusters(res.suffix_clusters || []);
        setSummary(res.summary || null);
      } catch {
        // 一時失敗時はローカル包含判定のみで継続
      } finally {
        if (seq === recalcSeqRef.current) {
          setRecalculating(false);
        }
      }
    }, 250);

    return () => window.clearTimeout(timer);
  }, [activeNgKey, activeNgTermsSorted, filterNoise, dedupeSubphrases, loading, workspaceId]);

  // 指定語句を包含する「より短い（影響範囲の大きい）NGルール」を返す（例: '家系譜' -> '系譜'）
  const getCoveringNgRule = (word: string): string | null => {
    for (const ng of activeNgTermsSorted) {
      if (ng.length >= word.length) break;
      if (word.includes(ng)) return ng;
    }
    return null;
  };

  // 部分文字列包含 OR 同一資料集合による残存0件（例: 'セノオ' -> 'ノオ楽', 'オ楽譜'）を統合判定
  const getAutoExcludedBy = (item: NgramRankItem): string | null => {
    if (isNgRule(rules[item.word])) return null;
    const sub = getCoveringNgRule(item.word);
    if (sub) return sub;
    if (item.remaining_count === 0 && item.covered_by && isNgRule(rules[item.covered_by])) {
      return item.covered_by;
    }
    return null;
  };

  // 全N-gram中の自動除外語句数（包含＋残存0件）を文字長ごとに集計
  const subsumedCountByLen = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [len, items] of Object.entries(rankings)) {
      let c = 0;
      for (const item of items) {
        if (getAutoExcludedBy(item) !== null) c++;
      }
      counts[len] = c;
    }
    return counts;
  }, [rankings, rules, activeNgTermsSorted]);

  const totalSubsumedInRankings = useMemo(
    () => Object.values(subsumedCountByLen).reduce((a, b) => a + b, 0),
    [subsumedCountByLen]
  );

  const handleToggle = (term: string, action: 'NG' | 'OK' = 'NG') => {
    setRules(prev => {
      const next = { ...prev };
      const cur = next[term];
      if ((action === 'NG' && isNgRule(cur)) || (action === 'OK' && isOkRule(cur))) {
        delete next[term];
      } else {
        next[term] = action;
      }
      return next;
    });
  };

  const handleToggleCluster = (cluster: SuffixClusterItem) => {
    // 既に自動除外されている語句は冗長登録せず、未包含・残存ありの語句のみを操作対象とする
    const actionableItems = cluster.items.filter(i => getAutoExcludedBy(i) === null);
    if (actionableItems.length === 0) return;
    const isExcluded = actionableItems.every(i => isNgRule(rules[i.word]));
    setRules(prev => {
      const next = { ...prev };
      if (isExcluded) {
        actionableItems.forEach(i => delete next[i.word]);
      } else {
        actionableItems.forEach(i => { next[i.word] = 'NG'; });
      }
      return next;
    });
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setError(null);
      await api.saveNgramRules(workspaceId, rules);
      setOriginalRules(rules);
    } catch (err: any) {
      setError(err.message || 'ルールの保存に失敗しました');
    } finally {
      setSaving(false);
    }
  };

  const handleApplyRules = async () => {
    try {
      if (hasChanges) {
        await api.saveNgramRules(workspaceId, rules);
        setOriginalRules(rules);
      }
      setApplying(true);
      setError(null);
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

  const toggleClusterOpen = (id: string) => {
    setExpandedClusters(prev => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  const openImpactDrawer = (ngram: string) => {
    setDrawerRuleValue(ngram);
    setDrawerRuleLabel(`タイトル含む: "${ngram}"`);
    setDrawerOpen(true);
  };

  const currentLenAllItems = useMemo(() => {
    if (selectedNgramLen === 'max') {
      return maximalPhrases;
    }
    return rankings[selectedNgramLen] || [];
  }, [selectedNgramLen, maximalPhrases, rankings]);

  const currentLenSubsumedCount = useMemo(() => {
    if (selectedNgramLen === 'max') {
      return maximalPhrases.filter(it => getAutoExcludedBy(it) !== null).length;
    }
    return subsumedCountByLen[selectedNgramLen] || 0;
  }, [selectedNgramLen, maximalPhrases, subsumedCountByLen, rules, activeNgTermsSorted]);
  const currentLenManualNgCount = useMemo(
    () => currentLenAllItems.filter(it => isNgRule(rules[it.word])).length,
    [currentLenAllItems, rules]
  );

  const matchesDisplayMode = (item: NgramRankItem) => {
    const isDirect = isNgRule(rules[item.word]);
    const isAuto = getAutoExcludedBy(item) !== null;
    if (displayMode === 'undecided') return !isDirect && !isAuto;
    if (displayMode === 'with_manual') return !isAuto;
    if (displayMode === 'excluded_only') return isDirect || isAuto;
    return true;
  };

  const currentRankings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = currentLenAllItems.filter(item => {
      if (q && !item.word.toLowerCase().includes(q)) return false;
      return matchesDisplayMode(item);
    });
    // 手動除外・除外済みのみ表示時は、除外済みの語句が下へ埋もれないよう元件数（手動NG優先）で見やすく並べる
    if (displayMode === 'excluded_only') {
      return [...filtered].sort((a, b) => {
        const aDirect = isNgRule(rules[a.word]) ? 1 : 0;
        const bDirect = isNgRule(rules[b.word]) ? 1 : 0;
        if (aDirect !== bDirect) return bDirect - aDirect;
        return b.count - a.count;
      });
    }
    if (displayMode === 'with_manual' || displayMode === 'all') {
      return [...filtered].sort((a, b) => b.count - a.count);
    }
    return filtered;
  }, [currentLenAllItems, searchQuery, displayMode, rules, activeNgTermsSorted]);

  const filteredSuffixClusters = useMemo(() => {
    const q = suffixSearchQuery.trim().toLowerCase();
    return suffixClusters
      .map(cluster => {
        const matchedItems = cluster.items.filter(item => {
          if (q && !item.word.toLowerCase().includes(q) && !cluster.name.toLowerCase().includes(q)) {
            return false;
          }
          return true;
        });
        const subsumedItems = matchedItems.filter(i => getAutoExcludedBy(i) !== null);
        const visibleItems = matchedItems.filter(i => matchesDisplayMode(i));
        return {
          cluster,
          matchedItems,
          visibleItems,
          subsumedCount: subsumedItems.length,
        };
      })
      .filter(entry => entry.visibleItems.length > 0);
  }, [suffixClusters, suffixSearchQuery, displayMode, rules, activeNgTermsSorted]);

  const totalSubsumedInSuffix = useMemo(
    () =>
      suffixClusters.reduce(
        (acc, c) => acc + c.items.filter(i => getAutoExcludedBy(i) !== null).length,
        0
      ),
    [suffixClusters, rules, activeNgTermsSorted]
  );

  const totalManualNgInSuffix = useMemo(
    () =>
      suffixClusters.reduce(
        (acc, c) => acc + c.items.filter(i => isNgRule(rules[i.word])).length,
        0
      ),
    [suffixClusters, rules]
  );

  // 上位ルール「例: 系譜」をクリックした際、該当する文字長タブへ移動して検索表示するヘルパー
  const jumpToParentRule = (parentRule: string) => {
    const targetLen = String(parentRule.length);
    if (rankings[targetLen]) {
      setSelectedNgramLen(targetLen);
    }
    if (displayMode === 'undecided') {
      setDisplayMode('with_manual');
    }
    setActiveTab('all');
    setSearchQuery(parentRule);
  };

  return (
    <div className="space-y-6">
      {/* 画面ヘッダー */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 text-sm text-slate-500 mb-1">
            <span className="font-semibold text-blue-600">Step 2-C</span>
            <span>•</span>
            <span>ルールベース・フィルタリング</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">タイトルN-gram・接尾辞クラスタ除外</h1>
          <p className="text-sm text-slate-600 mt-1">
            タイトルに含まれる頻出語句および「〜譜」「〜集」「〜史」などの接尾辞パターンをクラスタリングし、対象外の文書類型を除外します。
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <button
            onClick={loadData}
            disabled={loading}
            className="inline-flex items-center px-3 py-2 border border-slate-300 rounded-md shadow-sm text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            再読み込み
          </button>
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

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg flex items-center space-x-2 text-red-700 text-sm">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* タブナビゲーション */}
      <div className="flex border-b border-slate-200">
        <button
          onClick={() => setActiveTab('suffix')}
          className={`py-3 px-4 text-sm font-medium border-b-2 flex items-center space-x-2 ${
            activeTab === 'suffix'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>接尾辞クラスタリング</span>
          <span className="ml-1.5 px-2 py-0.5 text-xs bg-slate-100 text-slate-600 rounded-full">
            {suffixClusters.length} グループ
          </span>
        </button>

        <button
          onClick={() => setActiveTab('all')}
          className={`py-3 px-4 text-sm font-medium border-b-2 flex items-center space-x-2 ${
            activeTab === 'all'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300'
          }`}
        >
          <Hash className="w-4 h-4" />
          <span>頻出N-gram全件</span>
          <span className="ml-1.5 px-2 py-0.5 text-xs bg-slate-100 text-slate-600 rounded-full">
            {Object.values(rankings).reduce((acc, curr) => acc + curr.length, 0)} 語句
          </span>
        </button>

        {summary && (
          <div className="ml-auto flex items-center gap-3 px-3 py-2 text-xs text-slate-600">
            <span>
              対象: <strong className="font-mono text-slate-800">{summary.active_titles.toLocaleString()}</strong> 件
            </span>
            {summary.excluded_by_ngrams > 0 && (
              <>
                <span className="text-slate-300">|</span>
                <span className="text-rose-700">
                  現NG除外予定: <strong className="font-mono">{summary.excluded_by_ngrams.toLocaleString()}</strong> 件
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-blue-700">
                  残存: <strong className="font-mono">{summary.remaining_titles.toLocaleString()}</strong> 件
                </span>
              </>
            )}
            {recalculating && (
              <span className="inline-flex items-center gap-1 text-blue-600">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>残存件数を再集計中...</span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* 選択中の手動除外ルール一覧チップバー（常時確認・ワンクリック解除可能） */}
      {!loading && activeNgTermsSorted.length > 0 && (
        <div className="bg-rose-50/60 border border-rose-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-rose-800 shrink-0">
            除外設定中 ({activeNgTermsSorted.length} 語句):
          </span>
          <div className="flex flex-wrap items-center gap-1.5 flex-1">
            {activeNgTermsSorted.map(term => (
              <span
                key={term}
                className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-rose-200 rounded text-xs font-mono text-rose-800 shadow-2xs"
              >
                <button
                  type="button"
                  onClick={() => openImpactDrawer(term)}
                  className="hover:underline"
                  title={`「${term}」の影響レコードを確認`}
                >
                  {term}
                </button>
                <button
                  type="button"
                  onClick={() => handleToggle(term, 'NG')}
                  className="text-rose-400 hover:text-rose-700"
                  title={`「${term}」の除外を解除`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* タブコンテンツ */}
      {loading ? (
        <div className="py-20 text-center text-slate-400 bg-white rounded-xl border border-slate-200">
          <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-blue-500 border-t-transparent mb-2"></div>
          <p>N-gramインデックスを分析中...</p>
        </div>
      ) : (
        <>
          {/* 1. 接尾辞クラスタリングタブ */}
          {activeTab === 'suffix' && (
            <div className="space-y-4">
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-700">
                  <b>タイトル末尾の接尾辞パターン（〜譜、〜集、〜録、〜図等）によるクラスタリング:</b>
                  <br />
                  上位NGルールに包含される語句（例:「系譜」→「家系譜」）や、同一資料群で残存0件となる共起語句（例:「セノオ」→「ノオ楽」「オ楽譜」）は自動除外されます。
                </div>

                <div className="flex items-center flex-wrap gap-2">
                  <div className="relative w-56">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="接尾辞・語句を検索..."
                      value={suffixSearchQuery}
                      onChange={(e) => setSuffixSearchQuery(e.target.value)}
                      className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {suffixSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setSuffixSearchQuery('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        title="検索をクリア"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden text-xs">
                    {([
                      { id: 'undecided', label: '未検討のみ' },
                      { id: 'with_manual', label: `手動除外も表示 (${totalManualNgInSuffix})` },
                      { id: 'all', label: `すべて表示 (自動除外+${totalSubsumedInSuffix})` },
                      { id: 'excluded_only', label: `除外済みのみ (${totalManualNgInSuffix + totalSubsumedInSuffix})` },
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
              </div>

              {filteredSuffixClusters.length === 0 ? (
                <div className="bg-white p-12 text-center text-slate-400 rounded-xl border border-slate-200 space-y-2">
                  <div>
                    {suffixSearchQuery.trim()
                      ? `「${suffixSearchQuery.trim()}」に一致する接尾辞クラスタが見つかりませんでした`
                      : displayMode === 'undecided' && (totalManualNgInSuffix + totalSubsumedInSuffix) > 0
                      ? 'すべての接尾辞クラスタ語句が除外済みです'
                      : displayMode === 'excluded_only'
                      ? '除外済みの接尾辞クラスタ語句はありません'
                      : '接尾辞クラスタが見つかりませんでした'}
                  </div>
                  {displayMode !== 'all' && (totalManualNgInSuffix + totalSubsumedInSuffix) > 0 && (
                    <button
                      type="button"
                      onClick={() => setDisplayMode('all')}
                      className="text-xs text-blue-600 hover:underline"
                    >
                      除外済みを含めてすべて表示する
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {filteredSuffixClusters.map(({ cluster, visibleItems, subsumedCount }) => {
                    const isExpanded = expandedClusters[cluster.cluster_id] ?? true;
                    const allEffectiveExcluded =
                      cluster.items.length > 0 &&
                      cluster.items.every(item => isNgRule(rules[item.word]) || getAutoExcludedBy(item) !== null);
                    const someEffectiveExcluded =
                      !allEffectiveExcluded &&
                      cluster.items.some(item => isNgRule(rules[item.word]) || getAutoExcludedBy(item) !== null);

                    return (
                      <div 
                        key={cluster.cluster_id}
                        className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col"
                      >
                        {/* クラスタヘッダー */}
                        <div className="p-4 bg-slate-50 border-b border-slate-100 flex items-center justify-between gap-2">
                          <div className="flex items-center space-x-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => handleToggleCluster(cluster)}
                              className="text-slate-400 hover:text-blue-600 focus:outline-none"
                              title="未包含の語句を一括除外/解除"
                            >
                              {allEffectiveExcluded ? (
                                <CheckSquare className="w-5 h-5 text-rose-600" />
                              ) : someEffectiveExcluded ? (
                                <MinusSquare className="w-5 h-5 text-amber-600" />
                              ) : (
                                <Square className="w-5 h-5 text-slate-300" />
                              )}
                            </button>
                            <span className="font-bold text-slate-800">
                              {cluster.name}
                            </span>
                            <span className="text-xs px-2 py-0.5 bg-slate-200 text-slate-700 rounded-full font-medium">
                              {visibleItems.length} 語句
                            </span>
                            {subsumedCount > 0 && (
                              <span className="text-[10px] px-1.5 py-0.5 bg-rose-50 text-rose-700 border border-rose-200 rounded-full font-medium">
                                自動除外 {subsumedCount}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center space-x-2 shrink-0">
                            <span className="text-xs font-semibold text-slate-600">
                              {cluster.remaining_count !== undefined && cluster.remaining_count !== cluster.total_count
                                ? `残存 ${cluster.remaining_count.toLocaleString()} 件 (元 ${cluster.total_count.toLocaleString()})`
                                : `計 ${cluster.total_count.toLocaleString()} 件`}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleClusterOpen(cluster.cluster_id)}
                              className="p-1 text-slate-400 hover:text-slate-600 rounded"
                            >
                              {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>

                        {/* クラスタ内語句リスト */}
                        {isExpanded && (
                        <div className="p-3 divide-y divide-slate-100 flex-1 max-h-56 overflow-y-auto">
                          {visibleItems.map(item => {
                            const isDirectNg = isNgRule(rules[item.word]);
                            const autoExcludedBy = getAutoExcludedBy(item);
                            const isEffectiveNg = isDirectNg || autoExcludedBy !== null;
                            const isApproved = !autoExcludedBy && isOkRule(rules[item.word]);
                            const hasResidualDiff =
                              item.remaining_count !== undefined && item.remaining_count !== item.count;
                            const isSubsumedText = !!autoExcludedBy && item.word.includes(autoExcludedBy);
                            return (
                              <div 
                                key={item.word}
                                className={`flex items-center justify-between py-1.5 px-2 hover:bg-slate-50 rounded text-xs gap-2 ${
                                  isDirectNg ? 'bg-rose-50/50' : autoExcludedBy ? 'bg-slate-100/70' : isApproved ? 'bg-emerald-50/50' : ''
                                }`}
                              >
                                <div className="flex items-center space-x-2 min-w-0 flex-wrap">
                                  {autoExcludedBy ? (
                                    <span
                                      className="text-rose-400 cursor-not-allowed"
                                      title={`NGルール「${autoExcludedBy}」により自動除外されています`}
                                    >
                                      <CheckSquare className="w-4 h-4" />
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleToggle(item.word, 'NG')}
                                      className="text-slate-400 hover:text-blue-600"
                                      title="除外(NG)トグル"
                                    >
                                      {isDirectNg ? (
                                        <CheckSquare className="w-4 h-4 text-rose-600" />
                                      ) : (
                                        <Square className="w-4 h-4 text-slate-300" />
                                      )}
                                    </button>
                                  )}
                                  <span className={`font-mono ${isEffectiveNg ? 'text-rose-700 line-through' : isApproved ? 'text-emerald-700 font-semibold' : 'text-slate-800'}`}>
                                    {item.word}
                                  </span>
                                  {autoExcludedBy && (
                                    <button
                                      type="button"
                                      onClick={() => jumpToParentRule(autoExcludedBy)}
                                      className="text-[10px] px-1.5 py-0.2 rounded bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100"
                                      title={`クリックして除外元ルール「${autoExcludedBy}」を表示`}
                                    >
                                      {isSubsumedText ? `「${autoExcludedBy}」で自動除外` : `「${autoExcludedBy}」で残存0件`}
                                    </button>
                                  )}
                                </div>

                                <div className="flex items-center space-x-2 shrink-0">
                                  <button
                                    type="button"
                                    disabled={!!autoExcludedBy}
                                    onClick={() => handleToggle(item.word, 'OK')}
                                    className={`px-1.5 py-0.5 rounded text-2xs font-bold border ${
                                      autoExcludedBy
                                        ? 'text-slate-300 border-slate-200 cursor-not-allowed bg-slate-50'
                                        : isApproved
                                        ? 'bg-emerald-600 text-white border-emerald-600'
                                        : 'text-slate-400 border-slate-200 hover:text-emerald-600'
                                    }`}
                                    title={autoExcludedBy ? `NGルール「${autoExcludedBy}」で全件除外済みのため個別OKは無効です` : '合格(OK)ルールとして明示採択'}
                                  >
                                    OK
                                  </button>
                                  <span className="text-slate-600 font-medium font-mono">
                                    {hasResidualDiff ? (
                                      <>
                                        <span>{item.remaining_count!.toLocaleString()} 件</span>
                                        <span className="text-[10px] text-slate-400 ml-1">
                                          (元 {item.count.toLocaleString()})
                                        </span>
                                      </>
                                    ) : (
                                      `${item.count.toLocaleString()} 件`
                                    )}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => openImpactDrawer(item.word)}
                                    className="p-0.5 text-slate-400 hover:text-blue-600"
                                    title="影響レコードを確認"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 2. 頻出N-gram全件タブ */}
          {activeTab === 'all' && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center flex-wrap gap-3">
                  <div className="relative w-64">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="語句を検索..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full pl-9 pr-8 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        title="検索をクリア"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center flex-wrap gap-1">
                    <span className="text-xs text-slate-500 mr-1">文字長:</span>
                    <button
                      type="button"
                      onClick={() => setSelectedNgramLen('max')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded font-medium ${
                        selectedNgramLen === 'max'
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                      title="2〜9文字全体から重複断片を除いた最長代表フレーズを件数順に表示"
                    >
                      <span>代表フレーズ統合</span>
                    </button>
                    {Object.keys(rankings)
                      .sort((a, b) => Number(a) - Number(b))
                      .map(len => {
                        const subCnt = subsumedCountByLen[len] || 0;
                        return (
                          <button
                            key={len}
                            type="button"
                            onClick={() => setSelectedNgramLen(len)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded font-medium ${
                              selectedNgramLen === len
                                ? 'bg-blue-600 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}
                          >
                            <span>{len}-gram</span>
                            {subCnt > 0 && (
                              <span className={`text-[10px] px-1 rounded font-mono ${
                                selectedNgramLen === len ? 'bg-blue-500 text-blue-50' : 'bg-rose-100 text-rose-700'
                              }`} title={`他NGルールで自動除外済み: ${subCnt} 語句`}>
                                -{subCnt}
                              </span>
                            )}
                          </button>
                        );
                      })}
                  </div>
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                  <div className="flex items-center gap-3 text-xs text-slate-600">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none" title="記号・括弧混じり、助詞断片、英単語途中の切り出しを候補から除外">
                      <input
                        type="checkbox"
                        checked={filterNoise}
                        onChange={(e) => setFilterNoise(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>ノイズ断片を除外</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none" title="同一フレーズから生まれる短いスライド窓断片を最長フレーズに集約">
                      <input
                        type="checkbox"
                        checked={dedupeSubphrases}
                        onChange={(e) => setDedupeSubphrases(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>
                        最長フレーズに集約
                        {summary?.collapsed_fragments ? ` (-${summary.collapsed_fragments}断片)` : ''}
                      </span>
                    </label>
                  </div>
                  <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden text-xs">
                    {([
                      { id: 'undecided', label: '未検討のみ' },
                      { id: 'with_manual', label: `手動除外も表示 (${currentLenManualNgCount})` },
                      { id: 'all', label: `すべて表示 (自動除外+${currentLenSubsumedCount})` },
                      { id: 'excluded_only', label: `除外済みのみ (${currentLenManualNgCount + currentLenSubsumedCount})` },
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

                  <div className="text-xs text-slate-500">
                    表示: {currentRankings.length} / {currentLenAllItems.length} 件
                    {totalSubsumedInRankings > 0 && (
                      <span className="ml-1.5 text-slate-400">
                        (全体自動除外 {totalSubsumedInRankings} 語句)
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
                <table className="min-w-full divide-y divide-slate-200">
                  <thead className="bg-slate-50 sticky top-0 z-10">
                    <tr>
                      <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-slate-500 w-16">
                        除外
                      </th>
                      <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-slate-500">
                        N-gram 語句
                      </th>
                      <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-slate-500 w-44">
                        残存件数 / 出現件数
                      </th>
                      <th scope="col" className="px-4 py-3 text-center text-xs font-semibold text-slate-500 w-28">
                        影響確認
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-slate-100">
                    {currentRankings.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-10 text-center text-xs text-slate-400">
                          {displayMode === 'undecided' && (currentLenManualNgCount + currentLenSubsumedCount) > 0 && !searchQuery.trim() ? (
                            <div className="space-y-2">
                              <div>この文字長の語句はすべて除外済みです。</div>
                              <button
                                type="button"
                                onClick={() => setDisplayMode('all')}
                                className="text-blue-600 hover:underline"
                              >
                                除外済みを含めてすべて表示する
                              </button>
                            </div>
                          ) : displayMode === 'excluded_only' ? (
                            'この文字長で除外済みの語句はありません'
                          ) : (
                            '該当する N-gram 語句がありません'
                          )}
                        </td>
                      </tr>
                    ) : (
                      currentRankings.map(item => {
                        const isDirectNg = isNgRule(rules[item.word]);
                        const autoExcludedBy = getAutoExcludedBy(item);
                        const isEffectiveNg = isDirectNg || autoExcludedBy !== null;
                        const isApproved = !autoExcludedBy && isOkRule(rules[item.word]);
                        const hasResidualDiff =
                          item.remaining_count !== undefined && item.remaining_count !== item.count;
                        const isSubsumedText = !!autoExcludedBy && item.word.includes(autoExcludedBy);
                        return (
                          <tr key={item.word} className={`hover:bg-slate-50 ${
                            isDirectNg ? 'bg-rose-50/40' : autoExcludedBy ? 'bg-slate-100/60' : isApproved ? 'bg-emerald-50/40' : ''
                          }`}>
                            <td className="px-4 py-3 text-center">
                              {autoExcludedBy ? (
                                <span
                                  className="inline-flex text-rose-400 cursor-not-allowed"
                                  title={`NGルール「${autoExcludedBy}」により全件自動除外されています（解除するには「${autoExcludedBy}」のチェックを外してください）`}
                                >
                                  <CheckSquare className="w-5 h-5" />
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleToggle(item.word, 'NG')}
                                  className="text-slate-400 hover:text-blue-600"
                                >
                                  {isDirectNg ? (
                                    <CheckSquare className="w-5 h-5 text-rose-600" />
                                  ) : (
                                    <Square className="w-5 h-5 text-slate-300" />
                                  )}
                                </button>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center flex-wrap gap-2">
                                <span className={`text-sm font-medium font-mono ${isEffectiveNg ? 'text-rose-700 line-through' : isApproved ? 'text-emerald-700 font-semibold' : 'text-slate-800'}`}>
                                  {item.word}
                                </span>
                                {selectedNgramLen === 'max' && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-500 font-mono">
                                    {item.length || item.word.length}字
                                  </span>
                                )}
                                {item.collapsed_count && item.collapsed_count > 0 && (
                                  <span
                                    className="text-[10px] px-1.5 py-0.2 rounded bg-blue-50 text-blue-700 border border-blue-200"
                                    title={`この最長フレーズに ${item.collapsed_count} 個の短い重複断片が集約されています`}
                                  >
                                    +{item.collapsed_count}断片集約
                                  </span>
                                )}
                                {autoExcludedBy && (
                                  <button
                                    type="button"
                                    onClick={() => jumpToParentRule(autoExcludedBy)}
                                    className="text-[11px] px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 font-medium"
                                    title={`NGルール「${autoExcludedBy}」により全該当資料が除外済みです（クリックで「${autoExcludedBy}」を表示）`}
                                  >
                                    {isSubsumedText
                                      ? `「${autoExcludedBy}」で自動除外`
                                      : `「${autoExcludedBy}」で残存0件（自動除外）`}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={!!autoExcludedBy}
                                  onClick={() => handleToggle(item.word, 'OK')}
                                  className={`px-1.5 py-0.5 rounded text-2xs font-bold border ${
                                    autoExcludedBy
                                      ? 'text-slate-300 border-slate-200 cursor-not-allowed bg-slate-50'
                                      : isApproved
                                      ? 'bg-emerald-600 text-white border-emerald-600'
                                      : 'text-slate-400 border-slate-200 hover:text-emerald-600'
                                  }`}
                                  title={autoExcludedBy ? `NGルール「${autoExcludedBy}」で全件除外済みのため個別OKは無効です` : '合格(OK)ルールとして明示採択'}
                                >
                                  OK
                                </button>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right font-semibold text-sm text-slate-700 font-mono">
                              {hasResidualDiff ? (
                                <div className="inline-flex items-baseline gap-1.5">
                                  <span className={item.remaining_count === 0 ? 'text-slate-400' : 'text-slate-800'}>
                                    {item.remaining_count!.toLocaleString()}
                                  </span>
                                  <span className="text-[11px] font-normal text-slate-400">
                                    / 元 {item.count.toLocaleString()}
                                  </span>
                                </div>
                              ) : (
                                item.count.toLocaleString()
                              )}
                            </td>
                            <td className="px-4 py-3 text-center">
                              <button
                                type="button"
                                onClick={() => openImpactDrawer(item.word)}
                                className="inline-flex items-center px-2 py-1 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                              >
                                <Eye className="w-3.5 h-3.5 mr-1" />
                                確認
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* 影響レコードドロワー */}
      <RuleImpactDrawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        workspaceId={workspaceId}
        ruleType="ngram"
        ruleValue={drawerRuleValue}
        ruleLabel={drawerRuleLabel}
        onApplyRule={
          drawerRuleValue &&
          (getCoveringNgRule(drawerRuleValue) ||
            Object.values(rankings)
              .flat()
              .some(it => it.word === drawerRuleValue && getAutoExcludedBy(it) !== null))
            ? undefined
            : (action) => {
                if (drawerRuleValue) {
                  setRules(prev => ({ ...prev, [drawerRuleValue]: action }));
                  setDrawerOpen(false);
                }
              }
        }
      />
    </div>
  );
};
