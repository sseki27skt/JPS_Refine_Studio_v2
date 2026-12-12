// -*- coding: utf-8 -*-
/**
 * Step 2-D: メタデータ属性・コレクション除外画面（案A・6軸対応）
 * - schema:category / schema:genre（非NDC）/ 提供元DB / 提供機関 / コレクション(isPartOf) / 関係種別(relationType)
 * - 軸横断の残存件数・自動除外元 (covered_by) リアルタイム再計算
 * - 4モード表示切替（未検討のみ / 手動除外も表示 / すべて表示 / 除外済みのみ）
 * - 影響レコード完全一覧ドロワー（RuleImpactDrawer）連携
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { api } from '../api/client';
import {
  FacetAxis,
  JobProgress,
  MetadataFacetItem,
  MetadataFacetStatsResponse,
  MetadataFacetStatsSummary
} from '../types/api';
import { RuleImpactDrawer } from '../components/RuleImpactDrawer';
import {
  SlidersHorizontal,
  Save,
  Play,
  Eye,
  Search,
  RefreshCw,
  Check,
  X,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Info
} from 'lucide-react';

interface Props {
  workspaceId: string;
  activeJob?: JobProgress | null;
  onJobStarted: (jobId: string) => void;
}

type DisplayMode = 'undecided' | 'with_manual_ng' | 'all' | 'excluded_only';

interface AxisMeta {
  key: FacetAxis;
  label: string;
  shortLabel: string;
  fieldHint: string;
  description: string;
}

const AXES: AxisMeta[] = [
  {
    key: 'category',
    label: 'カテゴリ',
    shortLabel: 'カテゴリ',
    fieldHint: 'schema:category',
    description: 'Japan Search 側で付与されたカテゴリ分類（例: 「広告」「国宝・重要文化財」など）。'
  },
  {
    key: 'genre',
    label: 'ジャンル (非NDC)',
    shortLabel: 'ジャンル',
    fieldHint: 'schema:genre（NDC/NDLC以外）',
    description: 'schema:genre のうち厳密検証で NDC/NDLC/NDL典拠と判定されなかった一般語・非標準コード（NDC等は Step 2-B へ自動統合済み）。'
  },
  {
    key: 'source_db',
    label: '提供元DB',
    shortLabel: '提供元DB',
    fieldHint: '資料URIプレフィックス',
    description: '資料ID（@id）に含まれる Japan Search 連携データベース識別子（例: nij11, najda, THERS_da 等）。'
  },
  {
    key: 'provider',
    label: '提供機関',
    shortLabel: '提供機関',
    fieldHint: 'provider / jps:sourceInfo',
    description: '資料の所蔵・提供機関名単位での一括除外または優先採用。'
  },
  {
    key: 'collection',
    label: 'コレクション',
    shortLabel: 'コレクション',
    fieldHint: 'schema:isPartOf',
    description: '特定のデジタルアーカイブ特集・シリーズ・コレクション単位での除外または採用。'
  },
  {
    key: 'relation_type',
    label: '関係種別',
    shortLabel: '関係種別',
    fieldHint: 'jps:agential[*].jps:relationType',
    description: '人物・団体と資料の関わり方の種別（例: 「制作.広告出稿」「関連.広告物出版」など）。'
  }
];

const AXIS_LABEL_MAP: Record<FacetAxis, string> = AXES.reduce((acc, a) => {
  acc[a.key] = a.shortLabel;
  return acc;
}, {} as Record<FacetAxis, string>);

const EMPTY_FACETS: Record<FacetAxis, MetadataFacetItem[]> = {
  category: [],
  genre: [],
  source_db: [],
  provider: [],
  collection: [],
  relation_type: []
};

const EMPTY_SUMMARY: MetadataFacetStatsSummary = {
  active_records: 0,
  remaining_records: 0,
  excluded_by_facets: 0
};

function formatRuleKeyDisplay(ruleKey: string): string {
  const idx = ruleKey.indexOf(':');
  if (idx < 0) return ruleKey;
  const ax = ruleKey.slice(0, idx) as FacetAxis;
  const val = ruleKey.slice(idx + 1);
  const label = AXIS_LABEL_MAP[ax] || ax;
  return `${label}: ${val}`;
}

export const FacetFilterView: React.FC<Props> = ({ workspaceId, activeJob, onJobStarted }) => {
  const [rules, setRules] = useState<Record<string, string>>({});
  const [facets, setFacets] = useState<Record<FacetAxis, MetadataFacetItem[]>>(EMPTY_FACETS);
  const [summary, setSummary] = useState<MetadataFacetStatsSummary>(EMPTY_SUMMARY);

  const [loading, setLoading] = useState(true);
  const [recalcLoading, setRecalcLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);

  const [activeAxis, setActiveAxis] = useState<FacetAxis>('category');
  const [searchQuery, setSearchQuery] = useState('');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('undecided');
  const [excludeAboutNg, setExcludeAboutNg] = useState(true);
  const [excludeNgramNg, setExcludeNgramNg] = useState(true);
  const [showManualNgDrawer, setShowManualNgDrawer] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerRuleKey, setDrawerRuleKey] = useState('');
  const [drawerLabel, setDrawerLabel] = useState('');

  const recalcTimerRef = useRef<number | null>(null);
  const initializedRef = useRef(false);

  const ngRulesList = useMemo(
    () => Object.entries(rules).filter(([, v]) => v === 'NG').map(([k]) => k).sort(),
    [rules]
  );

  const okRulesCount = useMemo(
    () => Object.values(rules).filter((v) => v === 'OK').length,
    [rules]
  );

  const ngRulesSignature = useMemo(() => ngRulesList.join('\u0001'), [ngRulesList]);

  const applyResponse = (res: MetadataFacetStatsResponse) => {
    setFacets(res.facets || EMPTY_FACETS);
    setSummary(res.summary || EMPTY_SUMMARY);
  };

  const loadData = async () => {
    setLoading(true);
    initializedRef.current = false;
    try {
      const savedRules = await api.getFacetRules(workspaceId);
      setRules(savedRules || {});
      const initialNg = Object.entries(savedRules || {})
        .filter(([, v]) => v === 'NG')
        .map(([k]) => k);
      const statsRes = await api.recalcFacetStats(
        workspaceId,
        initialNg,
        excludeAboutNg,
        excludeNgramNg
      );
      applyResponse(statsRes);
      initializedRef.current = true;
    } catch (err) {
      console.error('Failed to load facet stats:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  // NGルール変更・上位フィルタ除外トグル変更時に軸横断の残存件数をリアルタイム再計算
  useEffect(() => {
    if (!initializedRef.current) return;
    if (recalcTimerRef.current !== null) {
      window.clearTimeout(recalcTimerRef.current);
    }
    recalcTimerRef.current = window.setTimeout(async () => {
      setRecalcLoading(true);
      try {
        const res = await api.recalcFacetStats(
          workspaceId,
          ngRulesList,
          excludeAboutNg,
          excludeNgramNg
        );
        applyResponse(res);
      } catch (err) {
        console.error('Failed to recalculate facet stats:', err);
      } finally {
        setRecalcLoading(false);
      }
    }, 220);

    return () => {
      if (recalcTimerRef.current !== null) {
        window.clearTimeout(recalcTimerRef.current);
      }
    };
  }, [workspaceId, ngRulesSignature, excludeAboutNg, excludeNgramNg]);

  const isApplyJobRunning =
    activeJob?.workspace_id === workspaceId &&
    activeJob?.type === 'apply_rules' &&
    (activeJob.status === 'RUNNING' || activeJob.status === 'PENDING');

  const setRuleAction = (ruleKey: string, action: 'OK' | 'NG' | null) => {
    setRules((prev) => {
      const next = { ...prev };
      if (action === null || prev[ruleKey] === action) {
        delete next[ruleKey];
      } else {
        next[ruleKey] = action;
      }
      return next;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await api.saveFacetRules(workspaceId, rules);
      alert(res.message);
    } catch (err: any) {
      alert(err.message || '保存に失敗しました');
    } finally {
      setSaving(false);
    }
  };

  const handleApplyAll = async () => {
    if (applying || isApplyJobRunning) return;
    if (
      !confirm(
        '現在の属性・コレクションルールを保存し、Type・About・N-gramを含む全ルールをDuckDBに一括適用しますか？'
      )
    ) {
      return;
    }
    setApplying(true);
    try {
      await api.saveFacetRules(workspaceId, rules);
      const res = await api.applyRules(workspaceId);
      onJobStarted(res.job_id);
    } catch (err: any) {
      alert(err.message || '適用開始に失敗しました');
    } finally {
      setApplying(false);
    }
  };

  const openImpactDrawer = (item: MetadataFacetItem) => {
    setDrawerRuleKey(item.rule_key);
    setDrawerLabel(`${AXIS_LABEL_MAP[item.axis]}: ${item.value}`);
    setDrawerOpen(true);
  };

  const jumpToRuleKey = (ruleKey: string) => {
    const idx = ruleKey.indexOf(':');
    if (idx < 0) return;
    const ax = ruleKey.slice(0, idx) as FacetAxis;
    const val = ruleKey.slice(idx + 1);
    if (AXIS_LABEL_MAP[ax]) {
      setActiveAxis(ax);
      setDisplayMode('all');
      setSearchQuery(val);
    }
  };

  // 軸ごとの未検討件数・自動除外件数カウント
  const axisBadges = useMemo(() => {
    const out: Record<FacetAxis, { undecided: number; autoExcluded: number; manualNg: number }> = {
      category: { undecided: 0, autoExcluded: 0, manualNg: 0 },
      genre: { undecided: 0, autoExcluded: 0, manualNg: 0 },
      source_db: { undecided: 0, autoExcluded: 0, manualNg: 0 },
      provider: { undecided: 0, autoExcluded: 0, manualNg: 0 },
      collection: { undecided: 0, autoExcluded: 0, manualNg: 0 },
      relation_type: { undecided: 0, autoExcluded: 0, manualNg: 0 }
    };
    for (const ax of AXES) {
      const list = facets[ax.key] || [];
      for (const it of list) {
        const st = rules[it.rule_key];
        const isManualNg = st === 'NG';
        const isAutoExcluded = !isManualNg && it.remaining_count === 0 && Boolean(it.covered_by);
        if (isManualNg) {
          out[ax.key].manualNg += 1;
        } else if (isAutoExcluded) {
          out[ax.key].autoExcluded += 1;
        } else if (it.remaining_count > 0) {
          out[ax.key].undecided += 1;
        }
      }
    }
    return out;
  }, [facets, rules]);

  const currentAxisMeta = AXES.find((a) => a.key === activeAxis) || AXES[0];

  const filteredItems = useMemo(() => {
    const list = facets[activeAxis] || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((it) => {
      const st = rules[it.rule_key];
      const isManualNg = st === 'NG';
      const isAutoExcluded = !isManualNg && it.remaining_count === 0 && Boolean(it.covered_by);

      if (displayMode === 'undecided' && (isManualNg || isAutoExcluded || it.remaining_count === 0)) {
        return false;
      }
      if (displayMode === 'with_manual_ng' && isAutoExcluded) {
        return false;
      }
      if (displayMode === 'excluded_only' && !isManualNg && !isAutoExcluded) {
        return false;
      }

      if (q) {
        const hay = `${it.value} ${it.sub_label || ''} ${it.rule_key}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [facets, activeAxis, rules, displayMode, searchQuery]);

  if (loading) {
    return (
      <div className="py-20 text-center text-slate-500">
        <RefreshCw className="w-8 h-8 animate-spin mx-auto mb-3 text-blue-500" />
        属性・コレクションの統計を集計中...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* ヘッダー */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <SlidersHorizontal className="w-5 h-5 text-blue-600" />
            Step 2-D: 属性・コレクション除外
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            カテゴリ・提供元DB・所蔵機関・コレクション・関係種別の 6 軸からノイズ群を一括除外します。ある軸を NG にすると、他軸の重複項目は自動で残存 0 件になります。
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={loadData}
            className="inline-flex items-center px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
            再読み込み
          </button>

          <button
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg shadow-xs disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5 mr-1.5 text-blue-600" />
            {saving ? '保存中...' : 'ルールを保存'}
          </button>

          <button
            onClick={handleApplyAll}
            disabled={applying || isApplyJobRunning}
            className="inline-flex items-center px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm disabled:opacity-50"
          >
            {applying || isApplyJobRunning ? (
              <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 mr-1.5" />
            )}
            {isApplyJobRunning
              ? `適用実行中 (${Math.round(activeJob?.percentage || 0)}%)...`
              : applying
              ? '開始中...'
              : '全ルールを一括適用'}
          </button>
        </div>
      </div>

      {/* ライブ集計サマリー & 上位ステップ連動チェック */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">集計母数:</span>
              <span className="font-bold text-slate-900 tabular-nums">
                {summary.active_records.toLocaleString()} 件
              </span>
            </div>
            <div className="h-3.5 w-px bg-slate-200" />
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">属性NG除外予定:</span>
              <span className="font-bold text-rose-600 tabular-nums">
                -{summary.excluded_by_facets.toLocaleString()} 件
              </span>
            </div>
            <div className="h-3.5 w-px bg-slate-200" />
            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">残存予定:</span>
              <span className="font-bold text-blue-700 tabular-nums">
                {summary.remaining_records.toLocaleString()} 件
              </span>
            </div>
            <div className="h-3.5 w-px bg-slate-200" />
            <div className="flex items-center gap-2 text-slate-600">
              <span>手動NG: <strong className="text-rose-700">{ngRulesList.length}</strong></span>
              <span>手動OK: <strong className="text-emerald-700">{okRulesCount}</strong></span>
            </div>
            {recalcLoading && (
              <span className="inline-flex items-center text-blue-600 font-medium">
                <RefreshCw className="w-3 h-3 mr-1 animate-spin" />
                再計算中...
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={excludeAboutNg}
                onChange={(e) => setExcludeAboutNg(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              About除外済み資料を除く
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={excludeNgramNg}
                onChange={(e) => setExcludeNgramNg(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              N-gram除外済み資料を除く
            </label>
          </div>
        </div>

        {/* 手動NGルール折りたたみバー */}
        {ngRulesList.length > 0 && (
          <div className="border-t border-slate-100 pt-2.5">
            <button
              onClick={() => setShowManualNgDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 hover:text-rose-800"
            >
              {showManualNgDrawer ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
              設定中の手動NGルール ({ngRulesList.length} 件)
            </button>
            {showManualNgDrawer && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {ngRulesList.map((rk) => (
                  <span
                    key={rk}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-[11px] font-medium text-rose-800"
                  >
                    <button
                      onClick={() => jumpToRuleKey(rk)}
                      className="hover:underline"
                      title="該当タブへ移動"
                    >
                      {formatRuleKeyDisplay(rk)}
                    </button>
                    <button
                      onClick={() => setRuleAction(rk, null)}
                      className="text-rose-400 hover:text-rose-700"
                      title="NG解除"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 6軸タブナビゲーション */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50/70 px-3 pt-2.5 flex flex-wrap gap-1">
          {AXES.map((ax) => {
            const isActive = activeAxis === ax.key;
            const badge = axisBadges[ax.key];
            return (
              <button
                key={ax.key}
                onClick={() => {
                  setActiveAxis(ax.key);
                  setSearchQuery('');
                }}
                className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition-colors flex items-center gap-1.5 ${
                  isActive
                    ? 'bg-white text-blue-700 border-blue-600'
                    : 'text-slate-600 border-transparent hover:text-slate-900 hover:bg-slate-100/70'
                }`}
              >
                <span>{ax.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${
                    isActive
                      ? 'bg-blue-100 text-blue-700'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {badge.undecided}
                </span>
                {badge.manualNg > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums bg-rose-100 text-rose-700">
                    NG {badge.manualNg}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 軸の説明 + 検索 + 4モード表示切替 */}
        <div className="p-4 border-b border-slate-200 space-y-3 bg-white">
          <div className="flex items-start gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2">
            <Info className="w-3.5 h-3.5 text-slate-400 mt-0.5 flex-shrink-0" />
            <div>
              <span className="font-semibold text-slate-800 mr-1.5">{currentAxisMeta.label}</span>
              <code className="text-[11px] bg-slate-200/70 px-1.5 py-0.5 rounded text-slate-700 mr-2">
                {currentAxisMeta.fieldHint}
              </code>
              <span>{currentAxisMeta.description}</span>
            </div>
          </div>

          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`${currentAxisMeta.label}の値・機関名で検索...`}
                className="w-full pl-9 pr-8 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg text-[11px] font-medium">
              {(
                [
                  { id: 'undecided', label: '未検討のみ' },
                  { id: 'with_manual_ng', label: '手動除外も表示' },
                  { id: 'all', label: 'すべて表示' },
                  { id: 'excluded_only', label: '除外済みのみ' }
                ] as { id: DisplayMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => setDisplayMode(m.id)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    displayMode === m.id
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 一覧テーブル */}
        {filteredItems.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            現在のフィルタ条件に一致する項目はありません。
            {displayMode === 'undecided' &&
              (axisBadges[activeAxis].manualNg > 0 || axisBadges[activeAxis].autoExcluded > 0) && (
                <div className="mt-2">
                  <button
                    onClick={() => setDisplayMode('all')}
                    className="text-xs text-blue-600 hover:underline font-medium"
                  >
                    除外済み項目を含めてすべて表示する
                  </button>
                </div>
              )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredItems.map((item) => {
              const st = rules[item.rule_key];
              const isManualNg = st === 'NG';
              const isManualOk = st === 'OK';
              const isAutoExcluded =
                !isManualNg && item.remaining_count === 0 && Boolean(item.covered_by);

              return (
                <div
                  key={item.rule_key}
                  className={`px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 transition-colors ${
                    isManualNg
                      ? 'bg-rose-50/50'
                      : isManualOk
                      ? 'bg-emerald-50/40'
                      : isAutoExcluded
                      ? 'bg-slate-50/80 text-slate-400'
                      : 'hover:bg-slate-50'
                  }`}
                >
                  {/* 左側: NGチェック + 値 + 補足ラベル + 自動除外元 */}
                  <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                    <label
                      className="inline-flex items-center cursor-pointer mt-0.5 sm:mt-0"
                      title={isAutoExcluded ? '他ルールで既に残存0件です' : 'この属性値をNG除外に設定'}
                    >
                      <input
                        type="checkbox"
                        checked={isManualNg}
                        onChange={() => setRuleAction(item.rule_key, isManualNg ? null : 'NG')}
                        className="w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                      />
                    </label>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-sm font-medium break-all ${
                            isManualNg
                              ? 'text-rose-800 line-through'
                              : isAutoExcluded
                              ? 'text-slate-400 line-through'
                              : 'text-slate-900'
                          }`}
                        >
                          {item.value}
                        </span>

                        {item.sub_label && (
                          <span className="text-[11px] text-slate-500 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                            {item.sub_label}
                          </span>
                        )}

                        {isManualNg && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 border border-rose-200">
                            手動NG
                          </span>
                        )}

                        {isManualOk && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 border border-emerald-200">
                            優先OK
                          </span>
                        )}

                        {isAutoExcluded && item.covered_by && (
                          <button
                            onClick={() => jumpToRuleKey(item.covered_by!)}
                            className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors"
                            title="自動除外元のルールへ移動"
                          >
                            <span>「{formatRuleKeyDisplay(item.covered_by)}」で残存0件（自動除外）</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 右側: 残存/元件数 + OKボタン + 確認ボタン */}
                  <div className="flex items-center gap-2.5 flex-shrink-0 pl-7 sm:pl-0">
                    <div className="text-right tabular-nums">
                      <div className="text-xs font-bold text-slate-800">
                        残 {item.remaining_count.toLocaleString()} 件
                      </div>
                      {item.remaining_count !== item.count && (
                        <div className="text-[10px] text-slate-400">
                          元 {item.count.toLocaleString()} 件
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => setRuleAction(item.rule_key, isManualOk ? null : 'OK')}
                      disabled={isAutoExcluded}
                      title="この属性値に該当する資料を確定OKとして採用"
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        isManualOk
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-600 border-slate-300 hover:border-emerald-400 hover:text-emerald-700'
                      }`}
                    >
                      <Check className="w-3 h-3" />
                      OK
                    </button>

                    <button
                      onClick={() => openImpactDrawer(item)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors"
                      title="この属性値に該当する全資料を一覧表示"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      確認
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ルール影響レコード完全一覧ドロワー */}
      <RuleImpactDrawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        workspaceId={workspaceId}
        ruleType="facet"
        ruleValue={drawerRuleKey}
        ruleLabel={drawerLabel}
        onApplyRule={(action) => {
          setRuleAction(drawerRuleKey, action);
          setDrawerOpen(false);
        }}
      />
    </div>
  );
};
