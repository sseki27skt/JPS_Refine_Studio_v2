// -*- coding: utf-8 -*-
/**
 * NDC (日本十進分類法) 分類コード リストセレクターコンポーネント
 * - 日本語分類名付きのリストから直感的に複数選択
 * - 大分類別タブ ＆ リアルタイム検索フィルター
 * - 細分類（3桁等）の手動追加もハイブリッド対応
 * - 学術・落ち着きのあるUIデザインシステム準拠
 */
import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  NDC_MASTER_LIST,
  NDC_MAIN_CATEGORIES,
  getNdcLabel
} from '../constants/ndcMaster';
import {
  Search,
  Plus,
  X,
  Check,
  ChevronDown,
  Layers,
  Sparkles,
  RotateCcw
} from 'lucide-react';

interface Props {
  title: string;
  description: string;
  selectedCodes: string[];
  onChange: (newCodes: string[]) => void;
  variant?: 'primary' | 'danger';
  complementButton?: {
    label: string;
    onClick: () => void;
    title?: string;
  };
}

export const NdcSelector: React.FC<Props> = ({
  title,
  description,
  selectedCodes,
  onChange,
  variant = 'primary',
  complementButton
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('ALL');
  const [manualCode, setManualCode] = useState('');

  const pickerRef = useRef<HTMLDivElement>(null);

  // 外側クリックでピッカーを閉じる
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // 選択済みコードのSet（判定高速化）
  const selectedSet = useMemo(() => new Set(selectedCodes.map(c => c.trim())), [selectedCodes]);

  // フィルタリングされたNDCマスター項目
  const filteredList = useMemo(() => {
    return NDC_MASTER_LIST.filter(item => {
      if (activeCategory !== 'ALL' && item.mainCategory !== activeCategory) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const q = searchQuery.trim().toLowerCase();
      return (
        item.code.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q)
      );
    });
  }, [activeCategory, searchQuery]);

  // 項目のトグル選択
  const handleToggleCode = (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) return;
    if (selectedSet.has(trimmed)) {
      onChange(selectedCodes.filter(c => c.trim() !== trimmed));
    } else {
      onChange([...selectedCodes, trimmed]);
    }
  };

  // 手動入力からの追加
  const handleAddManual = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualCode.trim();
    if (!trimmed) return;
    // カンマや空白で複数入力された場合にも対応
    const incoming = trimmed.split(/[,、\s]+/).filter(Boolean);
    const next = [...selectedCodes];
    for (const c of incoming) {
      if (!next.includes(c)) {
        next.push(c);
      }
    }
    onChange(next);
    setManualCode('');
  };

  // 個別削除
  const handleRemove = (code: string) => {
    onChange(selectedCodes.filter(c => c.trim() !== code.trim()));
  };

  // 全解除
  const handleClearAll = () => {
    onChange([]);
  };

  // 現在表示されているカテゴリの一括選択
  const handleSelectAllFiltered = () => {
    const toAdd = filteredList.map(item => item.code).filter(c => !selectedSet.has(c));
    onChange([...selectedCodes, ...toAdd]);
  };

  const isPrimary = variant === 'primary';
  const badgeBg = isPrimary ? 'bg-blue-50 text-blue-800 border-blue-200' : 'bg-rose-50 text-rose-800 border-rose-200';
  const badgeHover = isPrimary ? 'hover:bg-blue-100 hover:text-blue-900' : 'hover:bg-rose-100 hover:text-rose-900';
  const accentBtn = isPrimary ? 'bg-blue-600 hover:bg-blue-700 text-white' : 'bg-rose-600 hover:bg-rose-700 text-white';

  return (
    <div className="space-y-2">
      {/* ヘッダー情報 */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${isPrimary ? 'bg-blue-500' : 'bg-rose-500'}`} />
            {title}
            <span className="text-[11px] font-normal text-slate-400">
              ({selectedCodes.length} 件指定)
            </span>
          </label>
          <p className="text-[11px] text-slate-500 mt-0.5">{description}</p>
        </div>

        {/* 補助操作ボタン群 */}
        <div className="flex items-center gap-1.5">
          {complementButton && (
            <button
              type="button"
              onClick={complementButton.onClick}
              title={complementButton.title}
              className="px-2 py-1 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded text-[11px] font-medium flex items-center gap-1 transition-colors"
            >
              <Sparkles className="w-3 h-3 text-amber-600" />
              {complementButton.label}
            </button>
          )}
          {selectedCodes.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              className="px-2 py-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded text-[11px] flex items-center gap-0.5 transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              クリア
            </button>
          )}
        </div>
      </div>

      {/* 選択済みバッジ一覧表示ボックス */}
      <div className="min-h-[52px] p-2 bg-slate-50/80 border border-slate-200 rounded-lg flex flex-wrap gap-1.5 items-center">
        {selectedCodes.length === 0 ? (
          <span className="text-xs text-slate-400 italic px-1">
            {isPrimary ? '未指定（すべての分類コードが対象となります）' : '除外指定なし'}
          </span>
        ) : (
          selectedCodes.map(code => {
            const label = getNdcLabel(code);
            return (
              <span
                key={code}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs border font-mono transition-colors ${badgeBg}`}
              >
                <span>{label}</span>
                <button
                  type="button"
                  onClick={() => handleRemove(code)}
                  className={`p-0.5 rounded-full transition-colors ${badgeHover}`}
                  title={`${code} を解除`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            );
          })
        )}
      </div>

      {/* コントロールバー（リスト選択ボタン ＆ 手動追加欄） */}
      <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center relative" ref={pickerRef}>
        {/* リストから選択ボタン */}
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="flex-1 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 flex items-center justify-between shadow-2xs transition-colors"
        >
          <span className="flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-slate-500" />
            <span>NDC分類リスト（00〜99）から選択・追加</span>
          </span>
          <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>

        {/* 手動コード追加欄（3桁などの細分類用） */}
        <form onSubmit={handleAddManual} className="flex items-center gap-1.5 sm:w-60">
          <input
            type="text"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            placeholder="細分類コード直接入力 (例: 768)"
            className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono outline-none focus:border-slate-400 text-slate-700"
          />
          <button
            type="submit"
            disabled={!manualCode.trim()}
            className="px-2.5 py-2 bg-slate-700 hover:bg-slate-800 disabled:opacity-40 text-white rounded-lg text-xs font-medium shrink-0 flex items-center gap-1"
            title="コードを追加"
          >
            <Plus className="w-3 h-3" />
            追加
          </button>
        </form>

        {/* ドロップダウン選択ピッカー（ポップオーバー） */}
        {isOpen && (
          <div className="absolute top-full left-0 right-0 sm:right-auto sm:w-[580px] mt-1.5 bg-white border border-slate-200 rounded-xl shadow-xl z-40 p-3 space-y-2.5 animate-fadeIn">
            {/* 検索バー ＆ 一括選択 */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="コードまたは分類名で検索 (例: 音楽, 76, 哲学)..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-blue-500"
                  autoFocus
                />
              </div>
              <button
                type="button"
                onClick={handleSelectAllFiltered}
                className="px-2.5 py-1.5 border border-slate-200 hover:bg-slate-50 text-slate-600 rounded-lg text-[11px] font-medium shrink-0"
              >
                表示中を全選択
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-medium shrink-0"
              >
                完了
              </button>
            </div>

            {/* 大分類タブ */}
            <div className="flex gap-1 overflow-x-auto pb-1 border-b border-slate-100 text-xs scrollbar-thin">
              {NDC_MAIN_CATEGORIES.map(cat => {
                const isActive = activeCategory === cat.digit;
                return (
                  <button
                    key={cat.digit}
                    type="button"
                    onClick={() => setActiveCategory(cat.digit)}
                    className={`px-2 py-1 rounded-md text-[11px] whitespace-nowrap font-medium transition-colors ${
                      isActive
                        ? `${accentBtn} shadow-2xs`
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-600'
                    }`}
                  >
                    {cat.name}
                  </button>
                );
              })}
            </div>

            {/* 分類一覧グリッド */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 max-h-64 overflow-y-auto pr-1">
              {filteredList.length === 0 ? (
                <div className="col-span-2 py-6 text-center text-xs text-slate-400">
                  該当するNDC分類が見つかりません
                </div>
              ) : (
                filteredList.map(item => {
                  const isSelected = selectedSet.has(item.code);
                  return (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => handleToggleCode(item.code)}
                      className={`flex items-center justify-between p-2 rounded-lg text-left text-xs transition-colors border ${
                        isSelected
                          ? `${badgeBg} border-current font-medium`
                          : 'bg-white hover:bg-slate-50 border-slate-100 text-slate-700'
                      }`}
                    >
                      <span className="truncate pr-2">
                        <span className="font-mono font-semibold mr-1.5">{item.code}</span>
                        <span>{item.name}</span>
                      </span>
                      {isSelected ? (
                        <Check className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Plus className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-slate-100 text-[11px] text-slate-400">
              <span>全100区分中 {filteredList.length} 件を表示中</span>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="text-slate-500 hover:text-slate-800 font-medium"
              >
                閉じる
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

