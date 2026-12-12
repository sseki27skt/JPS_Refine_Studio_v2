// -*- coding: utf-8 -*-
/**
 * Step 1: LLMクエリ拡張 & Japan Search メタデータ一括取得画面
 * - 自然言語テーマからのLLM語彙拡張
 * - JPS rdf:type 全件カタログ & 件数確認 & 実例プレビューによる事前除外 (Blacklist) 設定
 * - SPARQL非同期一括取得ジョブ起動
 */
import React, { useState, useEffect, useMemo } from 'react';
import { api } from '../api/client';
import { WorkspaceMeta, RdfTypeCatalogItem, RdfTypeSampleItem, FetchPreset } from '../types/api';
import { NdcSelector } from '../components/NdcSelector';
import {
  DownloadCloud, Sparkles, Play, Settings, Save, Bookmark, Trash2,
  Filter, ExternalLink, RefreshCw, X, Eye, Layers, Search,
  ChevronDown, ChevronRight
} from 'lucide-react';

const RECOMMENDED_NOISE_TYPES = [
  "動物標本", "植物標本", "菌標本", "標本", "化石", "岩石・鉱物標本",
  "行政文書", "司法文書", "法人文書", "立法情報", "法規",
  "記事・論文", "記事", 
  "写真", "記録写真", "科学写真",
  "絵画", "彫刻", "版画", "工芸品", "木工",
  "地図", "地図資料",
  "映像資料", "動画", "音声資料", "録音資料",
  "展覧会", "公演", "上演",
  "ウェブサイト", "HTML", "ORG_Site", "ORG閲覧"
];

interface Props {
  workspace: WorkspaceMeta | null;
  onJobStarted: (jobId: string) => void;
}

export const FetchView: React.FC<Props> = ({ workspace, onJobStarted }) => {
  const [theme, setTheme] = useState(workspace?.research_theme || '');
  const [keywordsText, setKeywordsText] = useState('');
  const [ndcCodes, setNdcCodes] = useState<string[]>([]);
  const [excludeNdcCodes, setExcludeNdcCodes] = useState<string[]>([]);
  const [blacklistRdfTypes, setBlacklistRdfTypes] = useState<string[]>([]);
  const [dataEntitiesOnly, setDataEntitiesOnly] = useState(true);
  const [titleRegex, setTitleRegex] = useState('');
  const [descRegex, setDescRegex] = useState('');
  const [domainDef, setDomainDef] = useState('');
  const [resume, setResume] = useState(true);
  const [presets, setPresets] = useState<FetchPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState('');
  const [isSavingParams, setIsSavingParams] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // JPS rdf:type カタログ & 実例プレビュー状態
  const [typeCatalog, setTypeCatalog] = useState<RdfTypeCatalogItem[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);
  const [showTypeManagerModal, setShowTypeManagerModal] = useState(false);
  const [typeSearchKw, setTypeSearchKw] = useState('');
  const [samplePreviewType, setSamplePreviewType] = useState<RdfTypeCatalogItem | null>(null);
  const [sampleItems, setSampleItems] = useState<RdfTypeSampleItem[]>([]);
  const [isLoadingSamples, setIsLoadingSamples] = useState(false);

  const [isExpanding, setIsExpanding] = useState(false);
  const [isStartingFetch, setIsStartingFetch] = useState(false);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);
  const [showIncludeNdc, setShowIncludeNdc] = useState(false);
  const [showLlmConfig, setShowLlmConfig] = useState(false);
  const [llmProvider, setLlmProvider] = useState('gemini');
  const [llmModel, setLlmModel] = useState('gemini-4-hydrogen');
  const [llmApiBase, setLlmApiBase] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');

  const handleLlmProviderChange = (nextProv: string) => {
    setLlmProvider(nextProv);
    if (nextProv === 'gemini') {
      setLlmModel('gemini-4-hydrogen');
      setLlmApiBase('');
    } else if (nextProv === 'openrouter') {
      setLlmModel('google/gemini-2.0-flash-001');
      setLlmApiBase('https://openrouter.ai/api/v1');
    } else {
      setLlmModel('local-model');
      setLlmApiBase('http://localhost:1234/v1');
    }
  };

  const loadPresets = async () => {
    try {
      const list = await api.getFetchPresets();
      setPresets(list || []);
    } catch (err) {
      console.error('Failed to load fetch presets:', err);
    }
  };

  // ワークスペース切替時に保存済みパラメータを復元
  useEffect(() => {
    if (!workspace?.id) return;
    let cancelled = false;
    api.getFetchParams(workspace.id)
      .then((saved) => {
        if (cancelled) return;
        if (saved) {
          setTheme(saved.theme || workspace.research_theme || '');
          setKeywordsText((saved.keywords || []).join(', '));
          setNdcCodes(saved.ndc_codes || []);
          setExcludeNdcCodes(saved.exclude_ndc_codes || []);
          setBlacklistRdfTypes(saved.blacklist_rdf_types || []);
          setDataEntitiesOnly(saved.data_entities_only !== false);
          setTitleRegex(saved.title_regex || '');
          setDescRegex(saved.desc_regex || '');
          setDomainDef(saved.domain_definition || '');
        } else {
          setTheme(workspace.research_theme || '');
          setKeywordsText('');
          setNdcCodes([]);
          setExcludeNdcCodes([]);
          setBlacklistRdfTypes([]);
          setDataEntitiesOnly(true);
          setTitleRegex('');
          setDescRegex('');
          setDomainDef(workspace.research_theme || '');
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [workspace?.id]);

  // カタログ取得
  const loadTypeCatalog = async (forceRefresh: boolean = false) => {
    setIsLoadingCatalog(true);
    try {
      const data = await api.getTypeCatalog(forceRefresh);
      setTypeCatalog(data);
    } catch (err) {
      console.error('Failed to load type catalog:', err);
    } finally {
      setIsLoadingCatalog(false);
    }
  };

  // 代表資料の実例取得
  const loadTypeSamples = async (typeItem: RdfTypeCatalogItem) => {
    setSamplePreviewType(typeItem);
    setIsLoadingSamples(true);
    try {
      const samples = await api.getTypeSamples(typeItem.full_uri, 20);
      setSampleItems(samples);
    } catch (err) {
      console.error('Failed to load type samples:', err);
    } finally {
      setIsLoadingSamples(false);
    }
  };

  useEffect(() => {
    loadTypeCatalog();
    loadPresets();
  }, []);

  // カタログのMap作成
  const typeMap = useMemo(() => {
    const map = new Map<string, RdfTypeCatalogItem>();
    typeCatalog.forEach(item => map.set(item.short_label, item));
    return map;
  }, [typeCatalog]);

  // 除外対象の見込総件数
  const totalDiscardEstimate = useMemo(() => {
    return blacklistRdfTypes.reduce((acc, lbl) => {
      const item = typeMap.get(lbl);
      return acc + (item?.count || 0);
    }, 0);
  }, [blacklistRdfTypes, typeMap]);

  // 推奨ノイズ一括追加
  const handleAddRecommendedNoise = () => {
    const newSet = new Set(blacklistRdfTypes);
    RECOMMENDED_NOISE_TYPES.forEach(t => {
      if (typeMap.has(t)) {
        newSet.add(t);
      }
    });
    setBlacklistRdfTypes(Array.from(newSet));
  };

  if (!workspace) return <div className="p-8 text-slate-500">プロジェクトを選択してください。</div>;

  const buildCurrentParams = () => ({
    theme: theme.trim(),
    keywords: keywordsText.split(/[,、\n]+/).map(w => w.trim()).filter(Boolean),
    ndc_codes: ndcCodes,
    exclude_ndc_codes: excludeNdcCodes,
    blacklist_rdf_types: blacklistRdfTypes,
    data_entities_only: dataEntitiesOnly,
    title_regex: titleRegex.trim() || null,
    desc_regex: descRegex.trim() || null,
    domain_definition: domainDef.trim() || null
  });

  const handleSaveParams = async () => {
    setIsSavingParams(true);
    setStatusMessage(null);
    try {
      await api.saveFetchParams(workspace.id, buildCurrentParams());
      setStatusMessage('現在の取得パラメータをワークスペースに保存しました。');
    } catch (err: any) {
      alert(`保存失敗: ${err.message}`);
    } finally {
      setIsSavingParams(false);
    }
  };

  const handleApplyPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const found = presets.find(p => p.id === presetId);
    if (!found) return;
    const p = found.params;
    setTheme(p.theme || '');
    setKeywordsText((p.keywords || []).join(', '));
    setNdcCodes(p.ndc_codes || []);
    setExcludeNdcCodes(p.exclude_ndc_codes || []);
    setBlacklistRdfTypes(p.blacklist_rdf_types || []);
    setDataEntitiesOnly(p.data_entities_only !== false);
    setTitleRegex(p.title_regex || '');
    setDescRegex(p.desc_regex || '');
    setDomainDef(p.domain_definition || '');
    setStatusMessage(`プリセット「${found.name}」を読み込みました。`);
  };

  const handleSaveAsPreset = async () => {
    const name = window.prompt('新規プリセット名を入力してください:', theme.trim() || 'カスタムプリセット');
    if (!name || !name.trim()) return;
    try {
      const created = await api.saveFetchPreset({
        name: name.trim(),
        description: `テーマ: ${theme.trim()}`,
        params: buildCurrentParams()
      });
      await loadPresets();
      setSelectedPresetId(created.id);
      setStatusMessage(`プリセット「${created.name}」を保存しました。`);
    } catch (err: any) {
      alert(`プリセット保存失敗: ${err.message}`);
    }
  };

  const handleDeletePreset = async () => {
    if (!selectedPresetId) return;
    if (!window.confirm('選択中のプリセットを削除しますか？')) return;
    try {
      await api.deleteFetchPreset(selectedPresetId);
      setSelectedPresetId('');
      await loadPresets();
    } catch (err: any) {
      alert(`プリセット削除失敗: ${err.message}`);
    }
  };

  const handleExpandQuery = async () => {
    if (!theme.trim()) return;
    setIsExpanding(true);
    setStatusMessage(null);
    setWarningMessage(null);
    try {
      const existing = keywordsText.split(/[,、\n]+/).map(w => w.trim()).filter(Boolean);
      const res = await api.expandQuery(workspace.id, {
        theme: theme.trim(),
        existing_keywords: existing,
        provider: llmProvider,
        api_base: llmApiBase.trim() || undefined,
        api_key: llmApiKey.trim() || undefined,
        model: llmModel.trim() || undefined
      });
      setKeywordsText(res.keywords.join(', '));
      setNdcCodes(res.ndc_codes || []);
      setExcludeNdcCodes(res.exclude_ndc_codes || []);
      setTitleRegex(res.title_regex || '');
      setDescRegex(res.desc_regex || '');
      setDomainDef(res.domain_definition || '');
      if (res.is_fallback) {
        setWarningMessage(
          `LLM拡張に失敗しフォールバック結果が適用されました: ${res.fallback_reason || '詳細不明'}`
        );
      } else {
        const modelInfo = res.used_model ? `（モデル: ${res.used_model}）` : '';
        setStatusMessage(`LLMによるクエリ拡張が完了しました${modelInfo}。`);
      }
    } catch (err: any) {
      setWarningMessage(`クエリ拡張に失敗しました: ${err.message}`);
    } finally {
      setIsExpanding(false);
    }
  };

  const handleStartFetch = async () => {
    const kws = keywordsText.split(/[,、\n]+/).map(w => w.trim()).filter(Boolean);

    if (kws.length === 0) {
      alert('検索キーワードを少なくとも1つ入力してください。');
      return;
    }

    setIsStartingFetch(true);
    setStatusMessage(null);
    try {
      const res = await api.startFetch(workspace.id, {
        theme: theme.trim(),
        keywords: kws,
        ndc_codes: ndcCodes,
        exclude_ndc_codes: excludeNdcCodes,
        blacklist_rdf_types: blacklistRdfTypes,
        data_entities_only: dataEntitiesOnly,
        title_regex: titleRegex.trim() || undefined,
        desc_regex: descRegex.trim() || undefined,
        domain_definition: domainDef.trim() || undefined,
        batch_size: 10,
        resume
      });
      onJobStarted(res.job_id);
      setStatusMessage(res.message);
    } catch (err: any) {
      alert(`取得ジョブ起動失敗: ${err.message}`);
    } finally {
      setIsStartingFetch(false);
    }
  };

  const filteredCatalog = typeCatalog.filter(item =>
    !typeSearchKw.trim() || item.short_label.toLowerCase().includes(typeSearchKw.trim().toLowerCase())
  );

  return (
    <div className="p-8 max-w-5xl mx-auto space-y-8 animate-fadeIn">
      <div>
        <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2.5">
          <DownloadCloud className="w-7 h-7 text-blue-600" />
          Step 1: LLMクエリ拡張 ＆ Japan Search メタデータ一括取得
        </h2>
        <p className="text-sm text-slate-500 mt-1">
          自然言語の研究テーマからLLMが関連語彙・NDC分類を自動拡張し、ジャパンサーチのSPARQLエンドポイントから3階層トリプル（親・子・孫ノード）を再帰取得します。
        </p>
      </div>

      {/* プリセット管理 & 状態通知 */}
      <div className="bg-white px-5 py-3.5 rounded-xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Bookmark className="w-4 h-4 text-slate-500" />
          <span className="text-xs font-semibold text-slate-700">取得設定プリセット:</span>
          <select
            value={selectedPresetId}
            onChange={(e) => handleApplyPreset(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-slate-50 outline-none focus:border-blue-500"
          >
            <option value="">-- プリセットから読み込み --</option>
            {presets.map(p => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleSaveAsPreset}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
          >
            現在設定をプリセット保存
          </button>
          {selectedPresetId && (
            <button
              type="button"
              onClick={handleDeletePreset}
              className="p-1.5 text-slate-400 hover:text-rose-600 rounded"
              title="選択中プリセットを削除"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={handleSaveParams}
          disabled={isSavingParams}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg disabled:opacity-50"
        >
          <Save className="w-3.5 h-3.5" />
          {isSavingParams ? '保存中...' : '設定を保存'}
        </button>
      </div>

      {statusMessage && (
        <div className="px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-xs font-medium">
          {statusMessage}
        </div>
      )}

      {warningMessage && (
        <div className="px-4 py-2.5 bg-amber-50 border border-amber-200 text-amber-900 rounded-lg text-xs font-medium break-all">
          {warningMessage}
        </div>
      )}

      {/* テーマ入力 & LLM拡張パネル */}
      <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-slate-800 text-sm flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-blue-600" />
            自然言語による研究テーマ設定 ＆ LLM語彙拡張
          </h3>
          <button
            type="button"
            onClick={() => setShowLlmConfig(v => !v)}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1 px-2.5 py-1 rounded border border-slate-200 bg-slate-50"
          >
            <Settings className="w-3.5 h-3.5" />
            {showLlmConfig ? 'LLM接続設定を閉じる' : `LLM接続設定 (${llmProvider}: ${llmModel})`}
          </button>
        </div>

        {showLlmConfig && (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
            <div className="space-y-1">
              <label className="font-semibold text-slate-700 block">プロバイダ</label>
              <select
                value={llmProvider}
                onChange={(e) => handleLlmProviderChange(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
              >
                <option value="gemini">Google Gemini Direct</option>
                <option value="openrouter">OpenRouter</option>
                <option value="local">Local LLM (OpenAI互換)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="font-semibold text-slate-700 block">モデル名</label>
              <input
                type="text"
                list={llmProvider === 'gemini' ? 'gemini-model-presets-fetch' : undefined}
                value={llmModel}
                onChange={(e) => setLlmModel(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono"
              />
              {llmProvider === 'gemini' && (
                <datalist id="gemini-model-presets-fetch">
                  <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (汎用デフォルト・無料枠あり)</option>
                  <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (最速・低コスト・無料枠あり)</option>
                  <option value="gemini-4-neon">Gemini 4 Neon (高速・高精度・有料枠)</option>
                  <option value="gemini-4-carbon">Gemini 4 Carbon (最強推論・有料枠)</option>
                </datalist>
              )}
            </div>
            <div className="space-y-1">
              <label className="font-semibold text-slate-700 block">API キー（省略時は環境変数）</label>
              <input
                type="password"
                value={llmApiKey}
                onChange={(e) => setLlmApiKey(e.target.value)}
                placeholder={llmProvider === 'gemini' ? 'GEMINI_API_KEY' : llmProvider === 'openrouter' ? 'sk-or-...' : '任意'}
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div className="space-y-1">
              <label className="font-semibold text-slate-700 block">API Base URL（OpenAI互換時）</label>
              <input
                type="text"
                value={llmApiBase}
                onChange={(e) => setLlmApiBase(e.target.value)}
                disabled={llmProvider === 'gemini'}
                placeholder="https://openrouter.ai/api/v1"
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>
          </div>
        )}

        <div className="space-y-2">
          <label className="text-xs font-semibold text-slate-700">研究対象ドメイン・収集テーマ</label>
          <div className="flex gap-3">
            <input
              type="text"
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              placeholder="例: 日本伝統音楽における古典籍の楽譜資料"
              className="flex-1 px-4 py-2 bg-slate-50 border border-slate-300 rounded-lg text-sm outline-none focus:border-blue-500 font-medium"
            />
            <button
              onClick={handleExpandQuery}
              disabled={isExpanding || !theme.trim()}
              className="px-5 py-2 bg-gradient-to-r from-blue-600 to-blue-600 hover:from-blue-700 hover:to-blue-700 text-white rounded-lg text-xs font-bold shadow-xs transition-all flex items-center gap-2 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              {isExpanding ? 'LLM語彙拡張中...' : 'LLMで検索語彙を自動拡張'}
            </button>
          </div>
        </div>
      </div>

      {/* 検索条件パラメータ設定 */}
      <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-xs space-y-6">
        <h3 className="font-bold text-slate-800 text-sm flex items-center gap-2">
          <Settings className="w-4 h-4 text-slate-600" />
          SPARQL検索条件パラメータ
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-700">検索キーワード (カンマ区切り)</label>
            <textarea
              rows={3}
              value={keywordsText}
              onChange={(e) => setKeywordsText(e.target.value)}
              className="w-full p-3 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono outline-none focus:border-blue-500"
            />
            <p className="text-[11px] text-slate-400">タイトル・説明文・主題を横断全文検索します。</p>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-700">ドメイン定義 (LLM判定用)</label>
            <textarea
              rows={3}
              value={domainDef}
              onChange={(e) => setDomainDef(e.target.value)}
              className="w-full p-3 bg-slate-50 border border-slate-300 rounded-lg text-xs outline-none focus:border-blue-500"
            />
            <p className="text-[11px] text-slate-400">Step 3 のセマンティック推論時に依拠する定義文。</p>
          </div>

          <div className="md:col-span-2 space-y-3">
            <NdcSelector
              title="事前除外 NDCコード (NG候補)"
              description="キーワードに偶発ヒットしやすい異分野（医学・工学・系譜等）をSPARQL時点で事前除外します。LLM拡張でも除外候補を自動生成します。"
              selectedCodes={excludeNdcCodes}
              onChange={setExcludeNdcCodes}
              variant="danger"
            />

            <div className="border border-slate-200 rounded-lg bg-slate-50/70">
              <button
                type="button"
                onClick={() => setShowIncludeNdc(v => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-slate-100/70 transition-colors rounded-lg"
              >
                <div className="flex items-center gap-2">
                  {showIncludeNdc ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  <span className="text-xs font-semibold text-slate-700">
                    詳細オプション: 特定 NDC 分類の無条件全件追加取得（任意・通常は空欄を推奨）
                  </span>
                  {ndcCodes.length > 0 && (
                    <span className="px-2 py-0.5 bg-amber-100 border border-amber-200 text-amber-800 text-[10px] font-bold rounded-full">
                      指定中: {ndcCodes.length} 件
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-slate-400">
                  {showIncludeNdc ? '閉じる' : '開く'}
                </span>
              </button>
              {showIncludeNdc && (
                <div className="px-3.5 pb-3.5 pt-1 border-t border-slate-200/80">
                  <NdcSelector
                    title="追加で全件収集する NDC分類コード（キーワード不一致も含む）"
                    description="ここに指定した NDC 配下の資料はキーワード一致なしで全件追加取得されます。広い2桁分類を入れると大量取得になるため、狭い細分類（3桁等）を丸ごと取りたい場合のみ手動指定してください。"
                    selectedCodes={ndcCodes}
                    onChange={setNdcCodes}
                    variant="primary"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700">タイトル正規表現 (任意・空欄時はキーワード自動生成)</label>
            <input
              type="text"
              value={titleRegex}
              onChange={(e) => setTitleRegex(e.target.value)}
              placeholder="空欄でキーワードから自動構築"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono outline-none focus:border-blue-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700">説明文正規表現 (任意・空欄時はタイトル正規表現を流用)</label>
            <input
              type="text"
              value={descRegex}
              onChange={(e) => setDescRegex(e.target.value)}
              placeholder="空欄でタイトル正規表現と同一"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* データ種別 (rdf:type) 事前除外セクション */}
        <div className="pt-4 border-t border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-800">データ種別 (rdf:type) 事前除外指定</span>
                <span className="px-2 py-0.5 bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-bold rounded-full">
                  除外: {blacklistRdfTypes.length} 種別
                </span>
                {totalDiscardEstimate > 0 && (
                  <span className="text-[11px] text-slate-500 font-mono">
                    （見込除外資料: 約 {totalDiscardEstimate.toLocaleString()} 件）
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                標本・行政文書・記事などの不要なデータ種別をSPARQL検索時点でブロック・除外します。全450+種別の件数や実例（20件）を確認しながら安全に設定できます。
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowTypeManagerModal(true)}
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors flex items-center gap-1.5"
              >
                <Layers className="w-3.5 h-3.5 text-blue-400" />
                カタログ・実例確認を開く
              </button>
              <button
                type="button"
                onClick={handleAddRecommendedNoise}
                className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-medium transition-colors flex items-center gap-1"
                title="標本、行政文書、記事、写真、絵画等を一括除外に追加"
              >
                <Filter className="w-3.5 h-3.5 text-rose-600" />
                推奨ノイズ一括除外
              </button>
              <button
                type="button"
                onClick={() => loadTypeCatalog(true)}
                disabled={isLoadingCatalog}
                className="p-1.5 text-slate-500 hover:text-slate-800 border border-slate-200 hover:bg-slate-50 rounded-lg text-xs transition-colors"
                title="JPSエンドポイントから種別カタログを最新再取得"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingCatalog ? 'animate-spin' : ''}`} />
              </button>
              {blacklistRdfTypes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setBlacklistRdfTypes([])}
                  className="px-2 py-1.5 text-slate-400 hover:text-rose-600 text-xs transition-colors"
                >
                  クリア
                </button>
              )}
            </div>
          </div>

          {/* 選択中の種別バッジ一覧 */}
          {blacklistRdfTypes.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 p-3 bg-slate-50 border border-slate-200 rounded-lg max-h-36 overflow-y-auto">
              {blacklistRdfTypes.map(lbl => {
                const item = typeMap.get(lbl);
                const cnt = item?.count || 0;
                return (
                  <span
                    key={lbl}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white border border-rose-200 text-rose-800 rounded-md text-xs font-medium shadow-2xs group"
                  >
                    <span>{lbl}</span>
                    <span className="text-[10px] text-slate-400 font-mono">({cnt.toLocaleString()}件)</span>
                    <button
                      type="button"
                      onClick={() => item && loadTypeSamples(item)}
                      className="text-slate-400 hover:text-blue-600 transition-colors ml-0.5"
                      title="この種別の最新実例20件を確認"
                    >
                      <Eye className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setBlacklistRdfTypes(blacklistRdfTypes.filter(x => x !== lbl))}
                      className="text-slate-400 hover:text-rose-600 transition-colors ml-0.5"
                      title="除外を解除"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          ) : (
            <div className="px-3 py-2 bg-slate-50 border border-dashed border-slate-200 rounded-lg text-xs text-slate-400">
              事前除外に指定されたデータ種別はありません。「カタログ・実例確認を開く」または「推奨ノイズ一括除外」から設定できます。
            </div>
          )}

          {/* 選択中種別のインライン実例プレビュー */}
          {samplePreviewType && !showTypeManagerModal && (
            <div className="p-4 bg-white border border-blue-200 rounded-xl shadow-xs space-y-3 animate-fadeIn">
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900">資料実例プレビュー: 【{samplePreviewType.short_label}】</span>
                    <span className="text-[11px] text-slate-500 font-mono">({samplePreviewType.count.toLocaleString()} 件中 最新20件)</span>
                  </div>
                  <p className="text-[10px] text-slate-400 font-mono truncate max-w-xl">{samplePreviewType.full_uri}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSamplePreviewType(null)}
                  className="p-1 text-slate-400 hover:text-slate-600 rounded"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {isLoadingSamples ? (
                <div className="py-6 text-center text-xs text-slate-500">
                  ジャパンサーチから代表資料を取得中...
                </div>
              ) : sampleItems.length > 0 ? (
                <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 text-slate-600 font-semibold">
                      <tr>
                        <th className="p-2 w-12 text-center">#</th>
                        <th className="p-2">タイトル</th>
                        <th className="p-2 w-32 font-mono text-[11px]">識別子 (ID)</th>
                        <th className="p-2 w-24 text-center">JPSリンク</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {sampleItems.map((s, idx) => (
                        <tr key={s.uri || idx} className="hover:bg-slate-50/80">
                          <td className="p-2 text-center text-slate-400 text-[11px]">{idx + 1}</td>
                          <td className="p-2 text-slate-800 font-medium">{s.title || '（無題）'}</td>
                          <td className="p-2 font-mono text-[10px] text-slate-500 truncate max-w-[120px]">{s.id}</td>
                          <td className="p-2 text-center">
                            <a
                              href={s.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:text-blue-800 font-semibold"
                            >
                              開く
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="py-4 text-center text-xs text-slate-400">
                  該当する資料が見つかりませんでした。
                </div>
              )}
            </div>
          )}
        </div>

        {/* 実行ボタン */}
        <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-2">
            <div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-800 font-semibold cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={dataEntitiesOnly}
                  onChange={(e) => setDataEntitiesOnly(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                資料エンティティ（jpsearch.go.jp/data/）のみを取得対象にする（推奨）
              </label>
              <p className="text-[11px] text-slate-500 pl-6">
                語彙定義（ndcvocab等）・NDL典拠・コレクション名・外部リンクノードを最初から除外します。
              </p>
            </div>
            <div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 font-medium cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={resume}
                  onChange={(e) => setResume(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                既存の中断データ・URIリストから再開する（レジューム）
              </label>
              <p className="text-[11px] text-slate-500 pl-6">
                ※ 検索条件を変更して最初から再収集する場合はチェックを外してください。
              </p>
            </div>
          </div>
          <button
            onClick={handleStartFetch}
            disabled={isStartingFetch}
            className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-md transition-colors flex items-center gap-2 disabled:opacity-50"
          >
            <Play className="w-4 h-4 fill-current" />
            {isStartingFetch ? 'ジョブ起動中...' : 'SPARQL全件取得ジョブを開始'}
          </button>
        </div>
      </div>

      {/* JPS rdf:type カタログ & 実例確認モーダル */}
      {showTypeManagerModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-fadeIn">
          <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[85vh] flex flex-col overflow-hidden border border-slate-200">
            {/* モーダルヘッダー */}
            <div className="p-5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                  <Layers className="w-5 h-5 text-blue-600" />
                  JPS データ種別 (rdf:type) 事前除外マネージャー
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  ジャパンサーチの全種別（{typeCatalog.length}件）から不要なカテゴリを選択して事前除外（Blacklist）します。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowTypeManagerModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* ツールバー */}
            <div className="p-4 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={typeSearchKw}
                  onChange={(e) => setTypeSearchKw(e.target.value)}
                  placeholder="種別名で絞り込み (例: 標本、記事、写真、文書...)"
                  className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs outline-none focus:border-blue-500"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddRecommendedNoise}
                  className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-semibold flex items-center gap-1"
                >
                  <Filter className="w-3.5 h-3.5" />
                  推奨ノイズ一括除外
                </button>
                <button
                  type="button"
                  onClick={() => setBlacklistRdfTypes([])}
                  className="px-3 py-1.5 border border-slate-200 hover:bg-slate-50 text-slate-600 rounded-lg text-xs"
                >
                  全除外解除
                </button>
              </div>
            </div>

            {/* サマリーバー */}
            <div className="px-5 py-2.5 bg-blue-50/60 border-b border-blue-100 text-xs text-blue-900 flex items-center justify-between">
              <span>
                現在 <strong>{blacklistRdfTypes.length} 種別</strong> を除外設定中
                （除外対象資料: 約 <strong>{totalDiscardEstimate.toLocaleString()} 件</strong>）
              </span>
              <span className="text-[11px] text-slate-500 font-mono">
                表示中: {filteredCatalog.length} / {typeCatalog.length} 種別
              </span>
            </div>

            {/* モーダル内 実例プレビュー枠 */}
            {samplePreviewType && (
              <div className="p-4 bg-slate-50/90 border-b border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      資料実例プレビュー: 【{samplePreviewType.short_label}】
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono">
                      (全 {samplePreviewType.count.toLocaleString()} 件中 最新20件)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSamplePreviewType(null)}
                    className="text-slate-400 hover:text-slate-700 text-xs flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" /> プレビューを閉じる
                  </button>
                </div>

                {isLoadingSamples ? (
                  <div className="py-4 text-center text-xs text-slate-500">
                    ジャパンサーチから代表資料を取得中...
                  </div>
                ) : sampleItems.length > 0 ? (
                  <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg bg-white">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 text-slate-600 font-semibold">
                        <tr>
                          <th className="p-1.5 w-10 text-center">#</th>
                          <th className="p-1.5">タイトル</th>
                          <th className="p-1.5 w-32 font-mono text-[11px]">識別子 (ID)</th>
                          <th className="p-1.5 w-20 text-center">リンク</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {sampleItems.map((s, idx) => (
                          <tr key={s.uri || idx} className="hover:bg-slate-50/80">
                            <td className="p-1.5 text-center text-slate-400 text-[11px]">{idx + 1}</td>
                            <td className="p-1.5 text-slate-800 font-medium truncate max-w-md">{s.title || '（無題）'}</td>
                            <td className="p-1.5 font-mono text-[10px] text-slate-500 truncate max-w-[120px]">{s.id}</td>
                            <td className="p-1.5 text-center">
                              <a
                                href={s.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-0.5 text-[11px] text-blue-600 hover:text-blue-800 font-semibold"
                              >
                                開く
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="py-2 text-center text-xs text-slate-400">
                    資料が取得できませんでした。
                  </div>
                )}
              </div>
            )}

            {/* 種別一覧テーブル */}
            <div className="flex-1 overflow-y-auto p-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {filteredCatalog.map(item => {
                  const isChecked = blacklistRdfTypes.includes(item.short_label);
                  return (
                    <div
                      key={item.full_uri}
                      className={`flex items-center justify-between p-2.5 rounded-lg border transition-colors ${
                        isChecked
                          ? 'bg-rose-50/60 border-rose-200 text-rose-900'
                          : 'bg-white border-slate-200 hover:bg-slate-50/80 text-slate-800'
                      }`}
                    >
                      <label className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setBlacklistRdfTypes([...blacklistRdfTypes, item.short_label]);
                            } else {
                              setBlacklistRdfTypes(blacklistRdfTypes.filter(x => x !== item.short_label));
                            }
                          }}
                          className="rounded border-slate-300 text-rose-600 focus:ring-rose-500 h-4 w-4"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold truncate">{item.short_label}</div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            {item.count.toLocaleString()} 件
                          </div>
                        </div>
                      </label>

                      <button
                        type="button"
                        onClick={() => loadTypeSamples(item)}
                        className="px-2 py-1 bg-white border border-slate-200 hover:border-blue-300 hover:text-blue-600 text-slate-500 rounded text-[11px] font-medium shadow-2xs transition-colors shrink-0 flex items-center gap-1"
                        title="この種別の代表資料20件を確認"
                      >
                        <Eye className="w-3 h-3" />
                        実例確認
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* モーダルフッター */}
            <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
              <span className="text-xs text-slate-500">
                チェックした種別はSPARQL収集時に除外されます。
              </span>
              <button
                type="button"
                onClick={() => {
                  setSamplePreviewType(null);
                  setShowTypeManagerModal(false);
                }}
                className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold shadow-xs transition-colors"
              >
                設定を確定して閉じる
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
