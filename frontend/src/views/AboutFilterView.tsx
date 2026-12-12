import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ClusterItem, ClusterSubItem, AboutClustersSummary, JobProgress } from '../types/api';
import { api } from '../api/client';
import { RuleImpactDrawer } from '../components/RuleImpactDrawer';
import { 
  FolderTree, 
  Tag, 
  Save, 
  Play, 
  Search, 
  Eye, 
  CheckSquare, 
  MinusSquare,
  Square, 
  AlertCircle,
  ChevronRight,
  ChevronDown,
  RefreshCw,
  BookOpen,
  Loader2,
  X
} from 'lucide-react';

interface AboutFilterViewProps {
  workspaceId: string;
  activeJob?: JobProgress | null;
  onJobStarted?: (jobId: string) => void;
}

const isNgRule = (val?: string) => val === 'NG' || val === '除外';
const isOkRule = (val?: string) => val === 'OK' || val === '合格';

export const AboutFilterView: React.FC<AboutFilterViewProps> = ({ workspaceId, activeJob, onJobStarted }) => {
  const isJobRunning = !!activeJob && (activeJob.status === 'RUNNING' || activeJob.status === 'PENDING');
  const [activeTab, setActiveTab] = useState<'ndc' | 'authority' | 'all'>('ndc');
  const [clusters, setClusters] = useState<ClusterItem[]>([]);
  const [summary, setSummary] = useState<AboutClustersSummary | null>(null);
  const [recalculating, setRecalculating] = useState(false);
  const [rules, setRules] = useState<Record<string, string>>({});
  const [originalRules, setOriginalRules] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [ndcSearchQuery, setNdcSearchQuery] = useState('');
  const [authoritySearchQuery, setAuthoritySearchQuery] = useState('');
  // 表示モード: 未検討のみ / 手動除外も表示 / すべて表示 / 除外済みのみ
  const [displayMode, setDisplayMode] = useState<'undecided' | 'with_manual' | 'all' | 'excluded_only'>('undecided');
  // 他ステップ（N-gram除外済み）も除いた残存資料のみで集計するオプション
  const [excludeNgramNg, setExcludeNgramNg] = useState<boolean>(false);
  const [showExcludedBar, setShowExcludedBar] = useState<boolean>(false);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const recalcSeqRef = useRef<number>(0);

  // アコーディオン開閉状態
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({});

  // 典拠・その他カテゴリの絞り込み
  const [authorityFilter, setAuthorityFilter] = useState<'ALL' | 'NDLSH' | 'NDLNA' | 'GENERAL'>('ALL');

  // インパクトドロワー用
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRuleValue, setDrawerRuleValue] = useState('');
  const [drawerRuleLabel, setDrawerRuleLabel] = useState('');
  const [drawerTargetKeywords, setDrawerTargetKeywords] = useState<string[] | null>(null);
  const [drawerTargetCluster, setDrawerTargetCluster] = useState<ClusterItem | null>(null);

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const rulesRes = await api.getAboutRules(workspaceId);
      const loadedRules = rulesRes || {};
      const initialNg = Object.entries(loadedRules)
        .filter(([, v]) => isNgRule(v))
        .map(([k]) => k)
        .sort();
      const clustersRes = await api.recalcAboutClusters(workspaceId, initialNg, excludeNgramNg);
      lastFetchedKeyRef.current = JSON.stringify({ ng: initialNg, exNg: excludeNgramNg });
      setRules(loadedRules);
      setOriginalRules(loadedRules);
      setClusters(clustersRes.clusters || []);
      setSummary(clustersRes.summary || null);
    } catch (err: any) {
      setError(err.message || '主題キーワードの取得に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [workspaceId]);

  const hasChanges = JSON.stringify(rules) !== JSON.stringify(originalRules);

  const activeNgTermsSorted = useMemo(
    () =>
      Object.entries(rules)
        .filter(([, v]) => isNgRule(v))
        .map(([k]) => k)
        .sort(),
    [rules]
  );

  const activeRecalcKey = useMemo(
    () => JSON.stringify({ ng: activeNgTermsSorted, exNg: excludeNgramNg }),
    [activeNgTermsSorted, excludeNgramNg]
  );

  // NGルール変更・N-gram除外連動切替時にバックエンドで残存件数・自動除外語句を高速再集計 (~0.4秒)
  useEffect(() => {
    if (loading || lastFetchedKeyRef.current === null) return;
    if (activeRecalcKey === lastFetchedKeyRef.current) return;

    const timer = window.setTimeout(async () => {
      const seq = ++recalcSeqRef.current;
      try {
        setRecalculating(true);
        const res = await api.recalcAboutClusters(workspaceId, activeNgTermsSorted, excludeNgramNg);
        if (seq !== recalcSeqRef.current) return;
        lastFetchedKeyRef.current = activeRecalcKey;
        setClusters(res.clusters || []);
        setSummary(res.summary || null);
      } catch {
        // 一時失敗時は既存表示を維持
      } finally {
        if (seq === recalcSeqRef.current) {
          setRecalculating(false);
        }
      }
    }, 250);

    return () => window.clearTimeout(timer);
  }, [activeRecalcKey, activeNgTermsSorted, excludeNgramNg, loading, workspaceId]);

  // 表記ゆれエイリアス（例: 763.2 / ndc#763.2 / ndc8#763.2）も含めて直接ルール状態を判定
  const getAliasesForKw = (cluster: ClusterItem | null, kw: string): string[] => {
    const al = cluster?.keyword_aliases?.[kw];
    return al && al.length > 0 ? al : [kw];
  };

  const isKwDirectNg = (cluster: ClusterItem | null, kw: string): boolean => {
    const aliases = getAliasesForKw(cluster, kw);
    return aliases.some(a => isNgRule(rules[a]));
  };

  const isKwDirectOk = (cluster: ClusterItem | null, kw: string): boolean => {
    const aliases = getAliasesForKw(cluster, kw);
    return aliases.some(a => isOkRule(rules[a]));
  };

  const getKwAutoExcludedBy = (cluster: ClusterItem | null, kw: string): string | null => {
    if (!cluster) return null;
    if (isKwDirectNg(cluster, kw)) return null;
    return cluster.keyword_covered_by?.[kw] || null;
  };

  const matchesKwDisplayMode = (cluster: ClusterItem, kw: string): boolean => {
    const isDirect = isKwDirectNg(cluster, kw);
    const isAuto = getKwAutoExcludedBy(cluster, kw) !== null;
    if (displayMode === 'undecided') return !isDirect && !isAuto;
    if (displayMode === 'with_manual') return !isAuto;
    if (displayMode === 'excluded_only') return isDirect || isAuto;
    return true;
  };

  const handleToggle = (key: string, targetAction: 'NG' | 'OK' = 'NG', cluster: ClusterItem | null = null) => {
    const aliases = getAliasesForKw(cluster, key);
    setRules(prev => {
      const next = { ...prev };
      const curNg = aliases.some(a => isNgRule(next[a]));
      const curOk = aliases.some(a => isOkRule(next[a]));
      // 表記ゆれ旧キーを掃除しつつ正規化キーへ統一
      aliases.forEach(a => delete next[a]);
      if ((targetAction === 'NG' && curNg) || (targetAction === 'OK' && curOk)) {
        // 解除完了
      } else {
        next[key] = targetAction;
      }
      return next;
    });
  };

  const getSelectionState = (cluster: ClusterItem, keywords: string[]) => {
    const total = keywords.length;
    if (total === 0) {
      return { excludedCount: 0, autoCount: 0, total: 0, isAllExcluded: false, isPartialExcluded: false };
    }
    let excludedCount = 0;
    let autoCount = 0;
    for (const k of keywords) {
      if (isKwDirectNg(cluster, k)) {
        excludedCount++;
      } else if (getKwAutoExcludedBy(cluster, k) !== null) {
        excludedCount++;
        autoCount++;
      }
    }
    return {
      excludedCount,
      autoCount,
      total,
      isAllExcluded: excludedCount === total,
      isPartialExcluded: excludedCount > 0 && excludedCount < total,
    };
  };

  const toggleKeywordsBatch = (cluster: ClusterItem, keywords: string[], action: 'NG' | 'OK' = 'NG') => {
    const actionable = keywords.filter(k => getKwAutoExcludedBy(cluster, k) === null);
    if (actionable.length === 0) return;
    const allMarked = action === 'NG'
      ? actionable.every(k => isKwDirectNg(cluster, k))
      : actionable.every(k => isKwDirectOk(cluster, k));
    setRules(prev => {
      const next = { ...prev };
      actionable.forEach(k => {
        const aliases = getAliasesForKw(cluster, k);
        aliases.forEach(a => delete next[a]);
        if (!allMarked) {
          next[k] = action;
        }
      });
      return next;
    });
  };

  const handleToggleCluster = (cluster: ClusterItem) => {
    toggleKeywordsBatch(cluster, cluster.keywords, 'NG');
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setError(null);
      await api.saveAboutRules(workspaceId, rules);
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
        await api.saveAboutRules(workspaceId, rules);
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

  const toggleNode = (id: string) => {
    setExpandedNodes(prev => ({
      ...prev,
      [id]: !prev[id]
    }));
  };

  const openImpactDrawer = (
    keyword: string,
    label?: string,
    targetKeywords?: string[],
    targetCluster?: ClusterItem
  ) => {
    setDrawerRuleValue(keyword);
    setDrawerRuleLabel(label || keyword);
    setDrawerTargetKeywords(targetKeywords && targetKeywords.length > 0 ? targetKeywords : null);
    setDrawerTargetCluster(targetCluster || null);
    setDrawerOpen(true);
  };

  // 全クラスタ横断の手動除外・自動除外統計（表示モードバッジ用）
  const globalModeStats = useMemo(() => {
    let undecided = 0;
    let manual = 0;
    let auto = 0;
    for (const c of clusters) {
      for (const k of c.keywords) {
        if (isKwDirectNg(c, k)) manual++;
        else if (getKwAutoExcludedBy(c, k) !== null) auto++;
        else undecided++;
      }
    }
    return { undecided, manual, auto, total: undecided + manual + auto };
  }, [clusters, rules]);

  // NDCクラスタと典拠・一般クラスタの分離（バックエンド実カテゴリ値に完全一致）
  const ndcClusters = useMemo(
    () => clusters.filter(c => c.category === 'ndc_tree' || c.category.toLowerCase().startsWith('ndc')),
    [clusters]
  );

  // NDC 3段階階層ツリー用の検索＋表示モードフィルタリング（類 1桁 ＞ 綱 2桁 ＞ 目 3桁 ＞ 細目）
  const filteredNdcTree = useMemo(() => {
    const q = ndcSearchQuery.trim().toLowerCase();

    const kwMatches = (c: ClusterItem, k: string) => {
      if (!q) return true;
      const lbl = c.keyword_labels?.[k];
      return k.toLowerCase().includes(q) || (!!lbl && lbl.toLowerCase().includes(q));
    };
    const nodeTextMatches = (node: ClusterSubItem) =>
      !q ||
      node.name.toLowerCase().includes(q) ||
      (!!node.code && node.code.toLowerCase().includes(q)) ||
      (!!node.label && node.label.toLowerCase().includes(q));

    const results: Array<{
      cluster: ClusterItem;
      subClusters: Array<{ sub2: ClusterSubItem; divClusters: ClusterSubItem[]; matchedSelf: boolean }>;
      matchedSelf: boolean;
    }> = [];

    for (const c of ndcClusters) {
      const c1Self =
        !!q &&
        (c.name.toLowerCase().includes(q) ||
          (!!c.resolved_label && c.resolved_label.toLowerCase().includes(q)));

      const matchedSub2: Array<{ sub2: ClusterSubItem; divClusters: ClusterSubItem[]; matchedSelf: boolean }> = [];

      for (const s2 of c.sub_clusters || []) {
        const s2Self = !!q && nodeTextMatches(s2);
        const divs = s2.sub_clusters || [];

        if (divs.length > 0) {
          const matchedDivs: ClusterSubItem[] = [];
          for (const d3 of divs) {
            const d3Self = !!q && nodeTextMatches(d3);
            const modeKws = d3.keywords.filter(k => matchesKwDisplayMode(c, k));
            if (modeKws.length === 0) continue;
            if (!q || c1Self || s2Self || d3Self) {
              matchedDivs.push({ ...d3, keywords: modeKws });
            } else {
              const hitKws = modeKws.filter(k => kwMatches(c, k));
              if (hitKws.length > 0) {
                matchedDivs.push({ ...d3, keywords: hitKws });
              }
            }
          }
          if (matchedDivs.length > 0) {
            const visibleS2Kws = matchedDivs.flatMap(d => d.keywords);
            matchedSub2.push({
              sub2: { ...s2, keywords: visibleS2Kws },
              divClusters: matchedDivs,
              matchedSelf: s2Self,
            });
          }
        } else {
          const modeKws = s2.keywords.filter(k => matchesKwDisplayMode(c, k));
          const finalKws = !q || c1Self || s2Self ? modeKws : modeKws.filter(k => kwMatches(c, k));
          if (finalKws.length > 0) {
            matchedSub2.push({ sub2: { ...s2, keywords: finalKws }, divClusters: [], matchedSelf: s2Self });
          }
        }
      }

      if (matchedSub2.length > 0) {
        results.push({ cluster: c, subClusters: matchedSub2, matchedSelf: c1Self });
      }
    }
    return results;
  }, [ndcClusters, ndcSearchQuery, displayMode, rules]);

  const expandNdcToLevel = (level: 0 | 2 | 3) => {
    setExpandedNodes(prev => {
      const next = { ...prev };
      for (const c of ndcClusters) {
        next[c.cluster_id] = level >= 2;
        for (const s2 of c.sub_clusters || []) {
          next[s2.id] = level >= 3;
          for (const d3 of s2.sub_clusters || []) {
            if (level === 0) next[d3.id] = false;
          }
        }
      }
      return next;
    });
  };

  const authorityClusters = useMemo(() => {
    const q = authoritySearchQuery.trim().toLowerCase();
    return clusters
      .filter(c => {
        const cat = (c.category || '').toLowerCase();
        if (cat === 'ndc_tree' || cat.startsWith('ndc')) return false;
        if (authorityFilter === 'NDLSH' && cat !== 'ndlsh_topic') return false;
        if (authorityFilter === 'NDLNA' && cat !== 'ndlna_person') return false;
        if (authorityFilter === 'GENERAL' && cat !== 'general') return false;
        return true;
      })
      .map(c => {
        const modeKws = c.keywords.filter(k => matchesKwDisplayMode(c, k));
        if (modeKws.length === 0) return null;
        if (!q) return { ...c, keywords: modeKws };
        const headerHit =
          c.name.toLowerCase().includes(q) ||
          (!!c.resolved_label && c.resolved_label.toLowerCase().includes(q));
        const kwHits = modeKws.filter(k => {
          const lbl = c.keyword_labels?.[k];
          return k.toLowerCase().includes(q) || (!!lbl && lbl.toLowerCase().includes(q));
        });
        if (!headerHit && kwHits.length === 0) return null;
        return { ...c, keywords: headerHit ? modeKws : kwHits };
      })
      .filter((c): c is ClusterItem => c !== null);
  }, [clusters, authorityFilter, authoritySearchQuery, displayMode, rules]);

  const filteredClusters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return clusters
      .map(c => {
        const modeKws = c.keywords.filter(k => matchesKwDisplayMode(c, k));
        if (modeKws.length === 0) return null;
        if (!q) return { ...c, keywords: modeKws };
        let headerHit =
          c.name.toLowerCase().includes(q) ||
          (!!c.resolved_label && c.resolved_label.toLowerCase().includes(q));
        if (!headerHit && c.sub_clusters) {
          for (const s2 of c.sub_clusters) {
            if (s2.name.toLowerCase().includes(q) || (s2.code && s2.code.toLowerCase().includes(q))) {
              headerHit = true;
              break;
            }
            for (const d3 of s2.sub_clusters || []) {
              if (d3.name.toLowerCase().includes(q) || (d3.code && d3.code.toLowerCase().includes(q))) {
                headerHit = true;
                break;
              }
            }
            if (headerHit) break;
          }
        }
        const kwHits = modeKws.filter(k => {
          const lbl = c.keyword_labels?.[k];
          return k.toLowerCase().includes(q) || (!!lbl && lbl.toLowerCase().includes(q));
        });
        if (!headerHit && kwHits.length === 0) return null;
        return { ...c, keywords: modeKws };
      })
      .filter((c): c is ClusterItem => c !== null);
  }, [clusters, searchQuery, displayMode, rules]);

  const renderKeywordChip = (cluster: ClusterItem, kw: string, isHit: boolean = false) => {
    const kwNg = isKwDirectNg(cluster, kw);
    const autoExcludedBy = getKwAutoExcludedBy(cluster, kw);
    const kwOk = !autoExcludedBy && isKwDirectOk(cluster, kw);
    const kwLbl = cluster.keyword_labels?.[kw];
    const kwCnt = cluster.keyword_counts?.[kw];
    const kwRem = cluster.keyword_remaining_counts?.[kw];
    const aliases = cluster.keyword_aliases?.[kw];
    const hasDiff = kwRem !== undefined && kwCnt !== undefined && kwRem !== kwCnt;
    const aliasNote = aliases && aliases.length > 1 ? ` (表記統合: ${aliases.join(', ')})` : '';

    return (
      <span
        key={kw}
        className={`inline-flex flex-wrap items-center gap-1 px-2 py-0.5 rounded border text-2xs max-w-full ${
          kwNg
            ? 'bg-rose-50 border-rose-200 text-rose-700'
            : autoExcludedBy
            ? 'bg-slate-100 border-slate-200 text-slate-500'
            : kwOk
            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
            : isHit
            ? 'bg-amber-50 border-amber-300 text-slate-900 font-semibold'
            : 'bg-white border-slate-200 text-slate-700'
        }`}
      >
        {autoExcludedBy ? (
          <span
            title={`「${autoExcludedBy}」により全件自動除外されています${aliasNote}`}
            className="inline-flex flex-wrap items-center gap-1 text-left"
          >
            <span className="font-mono font-semibold line-through text-rose-700">{kw}</span>
            {kwLbl && (
              <span className="text-slate-500 font-sans break-words whitespace-normal line-through">
                {kwLbl}
              </span>
            )}
            <span className="text-[10px] px-1 rounded bg-rose-50 text-rose-700 border border-rose-200">
              「{autoExcludedBy}」で自動除外
            </span>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => handleToggle(kw, 'NG', cluster)}
            title={`${kwLbl ? `${kw} [${kwLbl}]` : kw}${aliasNote} — クリックでNG(除外)トグル`}
            className="inline-flex flex-wrap items-center gap-1 text-left"
          >
            <span className={`font-mono font-semibold ${kwNg ? 'line-through' : ''}`}>{kw}</span>
            {kwLbl && (
              <span className="text-slate-500 font-sans break-words whitespace-normal">
                {kwLbl}
              </span>
            )}
          </button>
        )}
        {kwCnt !== undefined && (
          <span className="text-[10px] text-slate-400 font-mono">
            {hasDiff ? `(${kwRem!.toLocaleString()}/${kwCnt.toLocaleString()})` : `(${kwCnt.toLocaleString()})`}
          </span>
        )}
        {aliases && aliases.length > 1 && (
          <span
            className="text-[9px] px-1 rounded bg-slate-100 text-slate-500 font-mono"
            title={`統合済み表記: ${aliases.join(', ')}`}
          >
            +{aliases.length - 1}表記
          </span>
        )}
        <button
          type="button"
          disabled={!!autoExcludedBy}
          onClick={() => handleToggle(kw, 'OK', cluster)}
          className={`font-bold ${
            autoExcludedBy
              ? 'text-slate-300 cursor-not-allowed'
              : 'text-emerald-600 hover:underline'
          }`}
          title={autoExcludedBy ? `「${autoExcludedBy}」で自動除外済みのため無効` : 'OK(採択)トグル'}
        >
          OK
        </button>
        <button
          type="button"
          onClick={() => openImpactDrawer(kw, kwLbl ? `${kw} [${kwLbl}]` : kw, [kw], cluster)}
          className="text-slate-400 hover:text-blue-600"
          title="影響確認"
        >
          <Eye className="w-3 h-3" />
        </button>
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* 画面ヘッダー */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 text-sm text-slate-500 mb-1">
            <span className="font-semibold text-blue-600">Step 2-B</span>
            <span>•</span>
            <span>ルールベース・フィルタリング</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-800">主題・NDC分類（schema:about）除外</h1>
          <p className="text-sm text-slate-600 mt-1">
            Web NDL Authorities SPARQLと連携し、NDC階層ツリーおよびNDL典拠キーワードを分析・除外します。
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
      <div className="flex flex-wrap items-center border-b border-slate-200 gap-2">
        <button
          onClick={() => setActiveTab('ndc')}
          className={`py-3 px-4 text-sm font-medium border-b-2 flex items-center space-x-2 ${
            activeTab === 'ndc'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300'
          }`}
        >
          <FolderTree className="w-4 h-4" />
          <span>NDC 3段階階層ツリー</span>
          <span className="ml-1.5 px-2 py-0.5 text-xs bg-slate-100 text-slate-600 rounded-full">
            {filteredNdcTree.length}
          </span>
        </button>

        <button
          onClick={() => setActiveTab('authority')}
          className={`py-3 px-4 text-sm font-medium border-b-2 flex items-center space-x-2 ${
            activeTab === 'authority'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300'
          }`}
        >
          <BookOpen className="w-4 h-4" />
          <span>NDL典拠キーワード</span>
          <span className="ml-1.5 px-2 py-0.5 text-xs bg-slate-100 text-slate-600 rounded-full">
            {authorityClusters.length}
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
          <Tag className="w-4 h-4" />
          <span>全クラスタ・検索</span>
          <span className="ml-1.5 px-2 py-0.5 text-xs bg-slate-100 text-slate-600 rounded-full">
            {filteredClusters.length}
          </span>
        </button>

        {summary && (
          <div className="ml-auto flex items-center flex-wrap gap-3 px-3 py-2 text-xs text-slate-600">
            <span>
              対象: <strong className="font-mono text-slate-800">{summary.active_records.toLocaleString()}</strong> 件
            </span>
            {summary.excluded_by_about > 0 && (
              <>
                <span className="text-slate-300">|</span>
                <span className="text-rose-700">
                  現NG除外予定: <strong className="font-mono">{summary.excluded_by_about.toLocaleString()}</strong> 件
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-blue-700">
                  残存: <strong className="font-mono">{summary.remaining_records.toLocaleString()}</strong> 件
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

      {/* 全タブ共通: 表示モード切替 ＆ N-gram除外連動 ＆ 除外済みルール開閉バー */}
      {!loading && (
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 space-y-2.5 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center flex-wrap gap-2">
              <span className="text-xs font-medium text-slate-500">表示対象:</span>
              <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white overflow-hidden text-xs">
                {([
                  { id: 'undecided', label: `未検討のみ (${globalModeStats.undecided})` },
                  { id: 'with_manual', label: `手動除外も表示 (${globalModeStats.undecided + globalModeStats.manual})` },
                  { id: 'all', label: `すべて表示 (自動除外+${globalModeStats.auto})` },
                  { id: 'excluded_only', label: `除外済みのみ (${globalModeStats.manual + globalModeStats.auto})` },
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

            <div className="flex items-center flex-wrap gap-3">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={excludeNgramNg}
                  onChange={(e) => setExcludeNgramNg(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>N-gram除外済みの資料も除いて集計</span>
              </label>

              {activeNgTermsSorted.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowExcludedBar(prev => !prev)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                >
                  {showExcludedBar ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  <span>手動除外ルール一覧 ({activeNgTermsSorted.length})</span>
                </button>
              )}
            </div>
          </div>

          {showExcludedBar && activeNgTermsSorted.length > 0 && (
            <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
              {activeNgTermsSorted.map(term => (
                <span
                  key={term}
                  className="inline-flex items-center gap-1 px-2 py-0.5 bg-rose-50/70 border border-rose-200 rounded text-[11px] font-mono text-rose-800"
                >
                  <button
                    type="button"
                    onClick={() => openImpactDrawer(term, term)}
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
          )}
        </div>
      )}

      {/* タブコンテンツ */}
      {loading ? (
        <div className="py-20 text-center text-slate-400 bg-white rounded-xl border border-slate-200">
          <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-blue-500 border-t-transparent mb-2"></div>
          <p>NDC階層および典拠データを分析中...</p>
        </div>
      ) : (
        <>
          {/* 1. NDC階層ツリータブ (類 1桁 ＞ 綱 2桁 ＞ 目 3桁 ＞ 細目) */}
          {activeTab === 'ndc' && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 bg-slate-50 border-b border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="relative flex-1 min-w-[260px] max-w-md">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="NDC番号・分類名・キーワードで検索 (例: 768, 声楽, 雅楽, 仏教)..."
                      value={ndcSearchQuery}
                      onChange={(e) => setNdcSearchQuery(e.target.value)}
                      className="w-full pl-9 pr-8 py-1.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {ndcSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setNdcSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        title="検索をクリア"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-slate-500">
                      表示: {filteredNdcTree.length} 類 / {filteredNdcTree.reduce((acc, x) => acc + x.subClusters.length, 0)} 綱 / {filteredNdcTree.reduce((acc, x) => acc + x.subClusters.reduce((a2, s) => a2 + s.divClusters.length, 0), 0)} 目
                    </span>
                    <div className="flex items-center border border-slate-300 rounded-md overflow-hidden bg-white text-xs">
                      <button
                        type="button"
                        onClick={() => expandNdcToLevel(2)}
                        className="px-2.5 py-1 text-slate-600 hover:bg-slate-100 border-r border-slate-200"
                      >
                        2桁まで展開
                      </button>
                      <button
                        type="button"
                        onClick={() => expandNdcToLevel(3)}
                        className="px-2.5 py-1 text-slate-600 hover:bg-slate-100 border-r border-slate-200"
                      >
                        3桁まで展開
                      </button>
                      <button
                        type="button"
                        onClick={() => expandNdcToLevel(0)}
                        className="px-2.5 py-1 text-slate-600 hover:bg-slate-100"
                      >
                        折りたたむ
                      </button>
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>
                    ※ 1桁（類）・2桁（綱）・3桁（目）の各チェックボックスで配下を一括除外できます。3桁を展開すると全細目を個別に設定できます。
                  </span>
                  <span className="text-slate-400 hidden sm:inline">
                    典拠参照: JLA NDC9 / Web NDL Authorities SPARQL
                  </span>
                </div>
              </div>

              <div className="divide-y divide-slate-100 max-h-[720px] overflow-y-auto">
                {filteredNdcTree.length === 0 ? (
                  <div className="p-8 text-center text-slate-400 space-y-2">
                    <div>
                      {ndcSearchQuery.trim()
                        ? `「${ndcSearchQuery.trim()}」に一致する NDC 分類がありません`
                        : displayMode === 'undecided'
                        ? '未検討の NDC 分類はありません'
                        : '該当する NDC 分類データがありません'}
                    </div>
                    {displayMode !== 'all' && globalModeStats.total > 0 && (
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
                  filteredNdcTree.map(({ cluster, subClusters }) => {
                    const q = ndcSearchQuery.trim().toLowerCase();
                    const isSearching = q.length > 0;
                    const isExpanded = isSearching ? true : !!expandedNodes[cluster.cluster_id];
                    const visibleC1Kws = subClusters.flatMap(s => s.sub2.keywords);
                    const c1Sel = getSelectionState(cluster, visibleC1Kws);
                    const hasSub = subClusters.length > 0;
                    const c1HasDiff = cluster.remaining_count !== undefined && cluster.remaining_count !== cluster.total_count;

                    return (
                      <div key={cluster.cluster_id} className="border-b border-slate-100 last:border-b-0">
                        {/* Level 1: 類 (1桁) */}
                        <div className={`flex items-center justify-between py-2.5 px-4 hover:bg-slate-50 transition-colors ${
                          c1Sel.isAllExcluded ? 'bg-rose-50/50' : c1Sel.isPartialExcluded ? 'bg-amber-50/30' : ''
                        }`}>
                          <div className="flex items-center space-x-2.5 flex-1 min-w-0">
                            {hasSub ? (
                              <button
                                type="button"
                                onClick={() => toggleNode(cluster.cluster_id)}
                                className="text-slate-400 hover:text-slate-600 p-0.5 rounded"
                              >
                                {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                              </button>
                            ) : (
                              <span className="w-5" />
                            )}

                            <button
                              type="button"
                              onClick={() => toggleKeywordsBatch(cluster, visibleC1Kws, 'NG')}
                              className="text-slate-400 hover:text-blue-600 focus:outline-none"
                              title="この1桁（類）配下の表示中キーワードを一括除外/解除"
                            >
                              {c1Sel.isAllExcluded ? (
                                <CheckSquare className="w-4 h-4 text-rose-600" />
                              ) : c1Sel.isPartialExcluded ? (
                                <MinusSquare className="w-4 h-4 text-amber-600" />
                              ) : (
                                <Square className="w-4 h-4 text-slate-300" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => toggleNode(cluster.cluster_id)}
                              className="flex items-center flex-wrap gap-2 text-left min-w-0"
                            >
                              <span className="font-mono text-xs font-semibold px-2 py-0.5 bg-slate-100 text-slate-700 rounded">
                                {cluster.name}
                              </span>
                              <span className="text-xs text-slate-400">
                                ({subClusters.length} 綱 / {visibleC1Kws.length} 語)
                              </span>
                              {c1Sel.isPartialExcluded && (
                                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                  一部除外 {c1Sel.excludedCount}/{c1Sel.total}
                                </span>
                              )}
                            </button>
                          </div>

                          <div className="flex items-center space-x-3 shrink-0">
                            <span className="text-xs font-medium text-slate-600 font-mono">
                              {c1HasDiff ? (
                                <>
                                  <span>残存 {cluster.remaining_count!.toLocaleString()} 件</span>
                                  <span className="text-[10px] text-slate-400 ml-1">
                                    / 元 {cluster.total_count.toLocaleString()}
                                  </span>
                                </>
                              ) : (
                                `${cluster.total_count.toLocaleString()} 件`
                              )}
                            </span>
                            <button
                              type="button"
                              onClick={() => openImpactDrawer(visibleC1Kws[0] || cluster.name, `${cluster.name} (代表: ${visibleC1Kws[0] || ''})`, visibleC1Kws, cluster)}
                              className="p-1 text-slate-400 hover:text-blue-600 rounded"
                              title="影響レコードを確認"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {/* Level 2: 綱 (2桁) */}
                        {hasSub && isExpanded && (
                          <div className="bg-slate-50/40 pl-7 pr-4 py-1.5 space-y-1 border-t border-slate-100">
                            {subClusters.map(({ sub2, divClusters }) => {
                              const isSub2Expanded = isSearching ? true : !!expandedNodes[sub2.id];
                              const s2Sel = getSelectionState(cluster, sub2.keywords);
                              const hasDivs = divClusters.length > 0;
                              const s2PreviewCode = sub2.code || sub2.keywords[0] || sub2.name;
                              const s2HasDiff = sub2.remaining_count !== undefined && sub2.remaining_count !== sub2.count;

                              return (
                                <div key={sub2.id} className="border-l-2 border-slate-200 pl-3">
                                  <div className={`flex items-center justify-between py-1.5 px-2 rounded hover:bg-slate-100/70 transition-colors ${
                                    s2Sel.isAllExcluded ? 'bg-rose-50/50' : s2Sel.isPartialExcluded ? 'bg-amber-50/30' : ''
                                  }`}>
                                    <div className="flex items-center space-x-2 flex-1 min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => toggleNode(sub2.id)}
                                        className="text-slate-400 hover:text-slate-600 p-0.5 rounded"
                                      >
                                        {isSub2Expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => toggleKeywordsBatch(cluster, sub2.keywords, 'NG')}
                                        className="text-slate-400 hover:text-blue-600 focus:outline-none"
                                        title={`${sub2.name} 配下の全 ${sub2.keywords.length} 語を一括除外/解除`}
                                      >
                                        {s2Sel.isAllExcluded ? (
                                          <CheckSquare className="w-3.5 h-3.5 text-rose-600" />
                                        ) : s2Sel.isPartialExcluded ? (
                                          <MinusSquare className="w-3.5 h-3.5 text-amber-600" />
                                        ) : (
                                          <Square className="w-3.5 h-3.5 text-slate-300" />
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => toggleNode(sub2.id)}
                                        className="flex items-center flex-wrap gap-1.5 text-left min-w-0"
                                      >
                                        <span className={`font-mono text-xs font-semibold break-words ${
                                          s2Sel.isAllExcluded ? 'text-rose-700 line-through' : 'text-slate-800'
                                        }`}>
                                          {sub2.name}
                                        </span>
                                        <span className="text-[11px] text-slate-400">
                                          ({hasDivs ? `${divClusters.length} 目 / ` : ''}{sub2.keywords.length} 語)
                                        </span>
                                        {s2Sel.isPartialExcluded && (
                                          <span className="text-[10px] font-medium px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">
                                            一部除外 {s2Sel.excludedCount}/{s2Sel.total}
                                          </span>
                                        )}
                                      </button>
                                    </div>

                                    <div className="flex items-center space-x-3 shrink-0">
                                      <span className="text-xs text-slate-600 font-mono">
                                        {s2HasDiff ? (
                                          <>
                                            <span>残存 {sub2.remaining_count!.toLocaleString()} 件</span>
                                            <span className="text-[10px] text-slate-400 ml-1">/ 元 {sub2.count.toLocaleString()}</span>
                                          </>
                                        ) : (
                                          `${sub2.count.toLocaleString()} 件`
                                        )}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => openImpactDrawer(s2PreviewCode, sub2.name, sub2.keywords, cluster)}
                                        className="p-1 text-slate-400 hover:text-blue-600 rounded"
                                        title={`${sub2.name} の影響レコードを確認`}
                                      >
                                        <Eye className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>

                                  {/* Level 3: 目 (3桁) */}
                                  {isSub2Expanded && hasDivs && (
                                    <div className="pl-6 py-1 space-y-1">
                                      {divClusters.map(div3 => {
                                        const isDiv3Expanded = isSearching ? true : !!expandedNodes[div3.id];
                                        const d3Sel = getSelectionState(cluster, div3.keywords);
                                        const d3PreviewCode = div3.code || div3.keywords[0] || div3.name;
                                        const d3HasDiff = div3.remaining_count !== undefined && div3.remaining_count !== div3.count;

                                        return (
                                          <div key={div3.id} className="border-l border-slate-200 pl-3">
                                            <div className={`flex items-center justify-between py-1 px-2 rounded hover:bg-white transition-colors ${
                                              d3Sel.isAllExcluded ? 'bg-rose-50/50' : d3Sel.isPartialExcluded ? 'bg-amber-50/30' : ''
                                            }`}>
                                              <div className="flex items-center space-x-2 flex-1 min-w-0">
                                                <button
                                                  type="button"
                                                  onClick={() => toggleNode(div3.id)}
                                                  className="text-slate-400 hover:text-slate-600 p-0.5 rounded"
                                                >
                                                  {isDiv3Expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                                </button>

                                                <button
                                                  type="button"
                                                  onClick={() => toggleKeywordsBatch(cluster, div3.keywords, 'NG')}
                                                  className="text-slate-400 hover:text-blue-600 focus:outline-none"
                                                  title={`${div3.name} 配下の全 ${div3.keywords.length} 語を一括除外/解除`}
                                                >
                                                  {d3Sel.isAllExcluded ? (
                                                    <CheckSquare className="w-3.5 h-3.5 text-rose-600" />
                                                  ) : d3Sel.isPartialExcluded ? (
                                                    <MinusSquare className="w-3.5 h-3.5 text-amber-600" />
                                                  ) : (
                                                    <Square className="w-3.5 h-3.5 text-slate-300" />
                                                  )}
                                                </button>

                                                <button
                                                  type="button"
                                                  onClick={() => toggleNode(div3.id)}
                                                  className="flex items-center flex-wrap gap-1.5 text-left min-w-0"
                                                >
                                                  <span className={`text-xs font-medium break-words whitespace-normal ${
                                                    d3Sel.isAllExcluded ? 'text-rose-700 line-through' : 'text-slate-700'
                                                  }`}>
                                                    {div3.name}
                                                  </span>
                                                  <span className="text-[11px] text-slate-400">
                                                    ({div3.keywords.length} 語)
                                                  </span>
                                                  {d3Sel.isPartialExcluded && (
                                                    <span className="text-[10px] font-medium px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">
                                                      一部除外 {d3Sel.excludedCount}/{d3Sel.total}
                                                    </span>
                                                  )}
                                                </button>
                                              </div>

                                              <div className="flex items-center space-x-3 shrink-0">
                                                <span className="text-xs text-slate-500 font-mono">
                                                  {d3HasDiff ? (
                                                    <>
                                                      <span>残存 {div3.remaining_count!.toLocaleString()} 件</span>
                                                      <span className="text-[10px] text-slate-400 ml-1">/ 元 {div3.count.toLocaleString()}</span>
                                                    </>
                                                  ) : (
                                                    `${div3.count.toLocaleString()} 件`
                                                  )}
                                                </span>
                                                <button
                                                  type="button"
                                                  onClick={() => openImpactDrawer(d3PreviewCode, div3.name, div3.keywords, cluster)}
                                                  className="p-1 text-slate-400 hover:text-blue-600 rounded"
                                                  title={`${div3.name} の影響レコードを確認`}
                                                >
                                                  <Eye className="w-3.5 h-3.5" />
                                                </button>
                                              </div>
                                            </div>

                                            {/* Level 4: 全細目チップ（slice制限なし） */}
                                            {isDiv3Expanded && (
                                              <div className="pl-7 py-1.5 flex flex-wrap gap-1.5">
                                                {div3.keywords.map(kw => {
                                                  const kwLbl = cluster.keyword_labels?.[kw];
                                                  const isHit = isSearching && (
                                                    kw.toLowerCase().includes(q) || (!!kwLbl && kwLbl.toLowerCase().includes(q))
                                                  );
                                                  return renderKeywordChip(cluster, kw, isHit);
                                                })}
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}

                                  {/* フォールバック: 3桁 sub_clusters がない場合 */}
                                  {isSub2Expanded && !hasDivs && (
                                    <div className="pl-7 py-1.5 flex flex-wrap gap-1.5">
                                      {sub2.keywords.map(kw => renderKeywordChip(cluster, kw, false))}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* 2. NDL典拠キーワードタブ */}
          {activeTab === 'authority' && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center flex-wrap gap-2">
                  <span className="text-xs text-slate-500 font-medium">種別フィルタ:</span>
                  {(['ALL', 'NDLSH', 'NDLNA', 'GENERAL'] as const).map(f => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setAuthorityFilter(f)}
                      className={`px-2.5 py-1 text-xs rounded-full font-medium ${
                        authorityFilter === f
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {f === 'ALL' ? 'すべて' : f === 'NDLSH' ? '普通件名 (NDLSH)' : f === 'NDLNA' ? '人名・団体 (NDLNA)' : '一般・NDLC・階層'}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-3">
                  <div className="relative w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="典拠・NDLC・キーワード検索..."
                      value={authoritySearchQuery}
                      onChange={(e) => setAuthoritySearchQuery(e.target.value)}
                      className="w-full pl-8 pr-7 py-1 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {authoritySearchQuery && (
                      <button
                        type="button"
                        onClick={() => setAuthoritySearchQuery('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        title="検索をクリア"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="text-xs text-slate-500 shrink-0">
                    該当: {authorityClusters.length} 件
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
                        典拠ラベル / クラスタ名
                      </th>
                      <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-slate-500 w-32">
                        カテゴリ
                      </th>
                      <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-slate-500 w-32">
                        件数
                      </th>
                      <th scope="col" className="px-4 py-3 text-center text-xs font-semibold text-slate-500 w-28">
                        影響確認
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-slate-100">
                    {authorityClusters.map(c => {
                      const cSel = getSelectionState(c, c.keywords);
                      const isExpanded = !!expandedNodes[c.cluster_id];
                      const cHasDiff = c.remaining_count !== undefined && c.remaining_count !== c.total_count;
                      return (
                        <React.Fragment key={c.cluster_id}>
                        <tr className={`hover:bg-slate-50 ${cSel.isAllExcluded ? 'bg-rose-50/40' : cSel.isPartialExcluded ? 'bg-amber-50/20' : ''}`}>
                          <td className="px-4 py-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleToggleCluster(c)}
                              className="text-slate-400 hover:text-blue-600"
                            >
                              {cSel.isAllExcluded ? (
                                <CheckSquare className="w-5 h-5 text-rose-600" />
                              ) : cSel.isPartialExcluded ? (
                                <MinusSquare className="w-5 h-5 text-amber-600" />
                              ) : (
                                <Square className="w-5 h-5 text-slate-300" />
                              )}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => toggleNode(c.cluster_id)}
                              className="inline-flex items-center gap-1.5 text-left"
                            >
                              {isExpanded ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                              <span className={`text-sm font-medium ${cSel.isAllExcluded ? 'text-rose-700 line-through' : 'text-slate-800'}`}>
                                {c.name}
                              </span>
                              <span className="text-xs text-slate-400">({c.keywords.length} 語)</span>
                            </button>
                            {c.resolved_label && !c.name.includes(c.resolved_label) && (
                              <span className="text-xs text-slate-400 ml-2">({c.resolved_label})</span>
                            )}
                            {!isExpanded && c.keywords.length > 1 && (
                              <div className="pl-5 mt-1 text-[11px] text-slate-500 break-words font-mono">
                                配下: {c.keywords.slice(0, 4).map(k => c.keyword_labels?.[k] ? `${k}(${c.keyword_labels[k]})` : k).join(' / ')}
                                {c.keywords.length > 4 ? ` …他 ${c.keywords.length - 4} 語` : ''}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 text-xs rounded-full bg-slate-100 text-slate-600 font-medium">
                              {c.category}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-sm text-slate-700 font-mono">
                            {cHasDiff ? (
                              <div>
                                <span>{c.remaining_count!.toLocaleString()}</span>
                                <span className="text-[11px] font-normal text-slate-400 ml-1">/ 元 {c.total_count.toLocaleString()}</span>
                              </div>
                            ) : (
                              c.total_count.toLocaleString()
                            )}
                          </td>
                          <td className="px-4 py-3 text-center">
                            <button
                              type="button"
                              onClick={() => openImpactDrawer(c.keywords[0] || c.name, `${c.name} (代表: ${c.keywords[0] || ''})`, c.keywords, c)}
                              className="inline-flex items-center px-2 py-1 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                            >
                              <Eye className="w-3.5 h-3.5 mr-1" />
                              確認
                            </button>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={5} className="px-8 py-3">
                              <div className="flex flex-wrap gap-1.5 max-h-56 overflow-y-auto">
                                {c.keywords.slice(0, 150).map(kw => renderKeywordChip(c, kw, false))}
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3. 全クラスタ・検索タブ */}
          {activeTab === 'all' && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-3">
                <div className="relative w-80">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="任意のキーワード・NDC・典拠ラベルを検索..."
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
                <div className="text-xs text-slate-500">
                  表示件数: {filteredClusters.length} / {clusters.length} 件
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
                        クラスタ / キーワード
                      </th>
                      <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-slate-500 w-32">
                        カテゴリ
                      </th>
                      <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-slate-500 w-32">
                        件数
                      </th>
                      <th scope="col" className="px-4 py-3 text-center text-xs font-semibold text-slate-500 w-28">
                        影響確認
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-slate-100">
                    {filteredClusters.map(c => {
                      const cSel = getSelectionState(c, c.keywords);
                      const cHasDiff = c.remaining_count !== undefined && c.remaining_count !== c.total_count;
                      const q = searchQuery.trim().toLowerCase();
                      const matchedKws = q
                        ? c.keywords.filter(k => {
                            const lbl = c.keyword_labels?.[k];
                            return k.toLowerCase().includes(q) || (!!lbl && lbl.toLowerCase().includes(q));
                          })
                        : [];
                      const allNodeKey = `all_${c.cluster_id}`;
                      const isExpanded = !!expandedNodes[allNodeKey];
                      const previewTargetKw = matchedKws[0] || c.keywords[0] || c.name;
                      const previewTargetLbl = c.keyword_labels?.[previewTargetKw];
                      const previewTargetDisp = previewTargetLbl ? `${previewTargetKw} [${previewTargetLbl}]` : previewTargetKw;
                      const previewLabel = matchedKws[0]
                        ? `${c.name} (一致: ${previewTargetDisp})`
                        : `${c.name} (代表: ${previewTargetDisp})`;
                      // 展開時は検索一致語を先頭に優先表示
                      const orderedKeywords = q && matchedKws.length > 0
                        ? [...matchedKws, ...c.keywords.filter(k => {
                            const lbl = c.keyword_labels?.[k];
                            return !(k.toLowerCase().includes(q) || (!!lbl && lbl.toLowerCase().includes(q)));
                          })]
                        : c.keywords;

                      return (
                        <React.Fragment key={c.cluster_id}>
                        <tr className={`hover:bg-slate-50 ${cSel.isAllExcluded ? 'bg-rose-50/40' : cSel.isPartialExcluded ? 'bg-amber-50/20' : ''}`}>
                          <td className="px-4 py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={() => handleToggleCluster(c)}
                              className="text-slate-400 hover:text-blue-600 mt-0.5"
                              title="このクラスタ配下の全キーワードを一括除外/解除"
                            >
                              {cSel.isAllExcluded ? (
                                <CheckSquare className="w-5 h-5 text-rose-600" />
                              ) : cSel.isPartialExcluded ? (
                                <MinusSquare className="w-5 h-5 text-amber-600" />
                              ) : (
                                <Square className="w-5 h-5 text-slate-300" />
                              )}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => toggleNode(allNodeKey)}
                              className="inline-flex items-center gap-1.5 text-left"
                            >
                              {isExpanded ? <ChevronDown className="w-4 h-4 text-slate-400" /> : <ChevronRight className="w-4 h-4 text-slate-400" />}
                              <span className={`text-sm font-medium ${cSel.isAllExcluded ? 'text-rose-700 line-through' : 'text-slate-800'}`}>
                                {c.name}
                              </span>
                              <span className="text-xs text-slate-400">({c.keywords.length} 語)</span>
                            </button>
                            {c.resolved_label && !c.name.includes(c.resolved_label) && (
                              <span className="text-xs text-slate-500 ml-2">
                                ({c.resolved_label})
                              </span>
                            )}

                            {/* 検索語に一致した配下語をその場で個別確認・除外可能に表示 */}
                            {!isExpanded && q && matchedKws.length > 0 && (
                              <div className="pl-5 mt-1.5 flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded">
                                  配下一致 {matchedKws.length} 語
                                </span>
                                {matchedKws.slice(0, 6).map(kw => renderKeywordChip(c, kw, true))}
                                {matchedKws.length > 6 && (
                                  <button
                                    type="button"
                                    onClick={() => toggleNode(allNodeKey)}
                                    className="text-[11px] text-blue-600 hover:underline"
                                  >
                                    他 {matchedKws.length - 6} 語をすべて展開
                                  </button>
                                )}
                              </div>
                            )}

                            {/* 検索語なし時は配下キーワードのプレビューを表示 */}
                            {!isExpanded && (!q || matchedKws.length === 0) && c.keywords.length > 1 && (
                              <div className="pl-5 mt-1 text-[11px] text-slate-500 break-words font-mono">
                                配下: {c.keywords.slice(0, 4).map(k => c.keyword_labels?.[k] ? `${k}(${c.keyword_labels[k]})` : k).join(' / ')}
                                {c.keywords.length > 4 ? ` …他 ${c.keywords.length - 4} 語` : ''}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 align-top">
                            <span className="px-2 py-0.5 text-xs rounded-full bg-slate-100 text-slate-600">
                              {c.category}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-sm text-slate-700 align-top font-mono">
                            {cHasDiff ? (
                              <div>
                                <span>{c.remaining_count!.toLocaleString()}</span>
                                <span className="text-[11px] font-normal text-slate-400 ml-1">/ 元 {c.total_count.toLocaleString()}</span>
                              </div>
                            ) : (
                              c.total_count.toLocaleString()
                            )}
                          </td>
                          <td className="px-4 py-3 text-center align-top">
                            <button
                              type="button"
                              onClick={() => openImpactDrawer(previewTargetKw, previewLabel, [previewTargetKw], c)}
                              className="inline-flex items-center px-2 py-1 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                              title={previewLabel}
                            >
                              <Eye className="w-3.5 h-3.5 mr-1" />
                              確認
                            </button>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={5} className="px-8 py-3">
                              <div className="text-[11px] text-slate-500 mb-2 flex items-center justify-between">
                                <span>
                                  配下キーワード一覧（全 {c.keywords.length} 語中 上位 {Math.min(150, c.keywords.length)} 語表示・語クリックで個別除外 / OKで個別採択）
                                </span>
                                {q && matchedKws.length > 0 && (
                                  <span className="text-blue-700 font-semibold">
                                    検索語「{searchQuery.trim()}」一致 {matchedKws.length} 語を先頭に表示中
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-1.5 max-h-56 overflow-y-auto">
                                {orderedKeywords.slice(0, 150).map(kw => {
                                  const kwLbl = c.keyword_labels?.[kw];
                                  const isHit = !!q && (kw.toLowerCase().includes(q) || (!!kwLbl && kwLbl.toLowerCase().includes(q)));
                                  return renderKeywordChip(c, kw, isHit);
                                })}
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    })}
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
        ruleType="about"
        ruleValue={drawerRuleValue}
        ruleLabel={drawerRuleLabel}
        onApplyRule={(action) => {
          if (drawerTargetKeywords && drawerTargetKeywords.length > 0) {
            setRules(prev => {
              const next = { ...prev };
              drawerTargetKeywords.forEach(k => {
                const aliases = getAliasesForKw(drawerTargetCluster, k);
                aliases.forEach(a => delete next[a]);
                next[k] = action;
              });
              return next;
            });
            setDrawerOpen(false);
          } else if (drawerRuleValue) {
            handleToggle(drawerRuleValue, action, drawerTargetCluster);
            setDrawerOpen(false);
          }
        }}
      />
    </div>
  );
};
