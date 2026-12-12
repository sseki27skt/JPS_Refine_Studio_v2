// -*- coding: utf-8 -*-
/**
 * 常駐型バックグラウンドジョブ進捗バー（上部固定・経過時間・直近作業履歴付き）
 */
import React, { useState, useEffect } from 'react';
import { JobProgress } from '../types/api';
import { api } from '../api/client';
import {
  Loader2,
  StopCircle,
  CheckCircle,
  AlertCircle,
  Clock,
  History,
  X,
  ChevronDown,
  ChevronUp
} from 'lucide-react';

interface Props {
  job: JobProgress | null;
  recentJobs?: JobProgress[];
  onDismiss?: () => void;
  onJobStopped?: () => void;
}

const JOB_TYPE_LABELS: Record<string, string> = {
  sparql_fetch: 'SPARQLメタデータ一括取得',
  apply_rules: 'ルール一括適用・DuckDB同期',
  llm_classification: 'LLMセマンティック適合判定',
  llm_stage2: 'LLM判定不能群の再推論',
};

const STATUS_LABELS: Record<string, string> = {
  PENDING: '待機中',
  RUNNING: '実行中',
  COMPLETED: '完了',
  FAILED: 'エラー終了',
  STOPPED: '中断',
  IDLE: '待機',
};

function parseTimestampMs(ts?: string | null): number | null {
  if (!ts) return null;
  const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T');
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}時間${m}分${rem}秒`;
  if (m > 0) return `${m}分${rem}秒`;
  return `${rem}秒`;
}

function formatShortTime(ts?: string | null): string {
  if (!ts) return '';
  const parts = ts.split(/[ T]/);
  return parts.length >= 2 ? parts[1].slice(0, 8) : ts;
}

export const JobProgressBar: React.FC<Props> = ({
  job,
  recentJobs = [],
  onDismiss,
  onJobStopped
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [showHistory, setShowHistory] = useState(false);

  const isRunning = !!job && (job.status === 'RUNNING' || job.status === 'PENDING');
  const isCompleted = !!job && job.status === 'COMPLETED';
  const isFailed = !!job && job.status === 'FAILED';
  const isStopped = !!job && job.status === 'STOPPED';

  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isRunning, job?.job_id]);

  if (!job || job.status === 'IDLE') return null;

  const handleStop = async () => {
    if (!window.confirm('進行中のバックグラウンド処理を中断しますか？')) return;
    try {
      await api.stopJob(job.job_id);
      if (onJobStopped) onJobStopped();
    } catch (err: any) {
      alert(`中断リクエスト失敗: ${err.message}`);
    }
  };

  const startedMs = parseTimestampMs(job.started_at);
  const updatedMs = parseTimestampMs(job.updated_at);
  const elapsedSec = startedMs !== null
    ? ((isRunning ? nowMs : (updatedMs ?? nowMs)) - startedMs) / 1000
    : null;

  const isPercentStyleJob = job.type === 'apply_rules';
  const pct = Math.min(100, Math.max(0, Number(job.percentage || 0)));

  const etaStr =
    !isPercentStyleJob && job.eta_seconds && job.eta_seconds > 0
      ? `残り推定: 約${formatDuration(job.eta_seconds)}`
      : null;

  const jobLabel = JOB_TYPE_LABELS[job.type] || job.type;
  const statusLabel = STATUS_LABELS[job.status] || job.status;

  return (
    <div className="sticky top-0 z-40 shadow-sm">
      <div
        className={`border-b px-6 py-2.5 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-3 ${
          isRunning
            ? 'bg-blue-50 border-blue-200'
            : isCompleted
            ? 'bg-emerald-50 border-emerald-200'
            : isFailed
            ? 'bg-rose-50 border-rose-200'
            : 'bg-slate-100 border-slate-200'
        }`}
      >
        <div className="flex items-start md:items-center gap-3 min-w-0">
          {isRunning && <Loader2 className="w-5 h-5 text-blue-600 animate-spin flex-shrink-0 mt-0.5 md:mt-0" />}
          {isCompleted && <CheckCircle className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5 md:mt-0" />}
          {isFailed && <AlertCircle className="w-5 h-5 text-rose-600 flex-shrink-0 mt-0.5 md:mt-0" />}
          {isStopped && <StopCircle className="w-5 h-5 text-slate-500 flex-shrink-0 mt-0.5 md:mt-0" />}

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-sm text-slate-800">{jobLabel}</span>
              <span
                className={`text-[11px] px-2 py-0.5 rounded font-semibold border ${
                  isRunning
                    ? 'bg-blue-100/80 text-blue-800 border-blue-200'
                    : isCompleted
                    ? 'bg-emerald-100/80 text-emerald-800 border-emerald-200'
                    : isFailed
                    ? 'bg-rose-100/80 text-rose-800 border-rose-200'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                {statusLabel}
              </span>
              {elapsedSec !== null && (
                <span className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-600">
                  <Clock className="w-3 h-3" />
                  {isRunning ? `経過 ${formatDuration(elapsedSec)}` : `所要 ${formatDuration(elapsedSec)}`}
                </span>
              )}
              {job.updated_at && (
                <span className="text-[11px] font-mono text-slate-400">
                  更新 {formatShortTime(job.updated_at)}
                </span>
              )}
            </div>

            <p className="text-xs text-slate-700 mt-0.5 break-words">
              {job.stage}
              {isRunning && !isPercentStyleJob && job.total > 0 && (
                <span className="ml-1.5 font-mono text-slate-600">
                  ({job.current.toLocaleString()} / {job.total.toLocaleString()} 件・{pct.toFixed(1)}%)
                </span>
              )}
              {isRunning && isPercentStyleJob && (
                <span className="ml-1.5 font-mono text-blue-700 font-semibold">
                  ({Math.round(pct)}%)
                </span>
              )}
              {isRunning && etaStr && (
                <span className="ml-2 font-mono text-slate-500">{etaStr}</span>
              )}
            </p>

            {job.error_message && (
              <p className="text-xs text-rose-700 font-medium mt-0.5 break-all">
                {job.error_message}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 flex-shrink-0">
          {isRunning && (
            <div className="w-44 bg-slate-200 rounded-full h-2.5 overflow-hidden border border-slate-300">
              <div
                className="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(5, pct))}%` }}
              />
            </div>
          )}

          {recentJobs.length > 0 && (
            <button
              type="button"
              onClick={() => setShowHistory(v => !v)}
              className="flex items-center gap-1 px-2.5 py-1 bg-white/80 hover:bg-white text-slate-600 border border-slate-300 rounded text-xs font-medium transition-colors"
              title="直近のバックグラウンド作業履歴を表示"
            >
              <History className="w-3.5 h-3.5" />
              履歴 ({recentJobs.length})
              {showHistory ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          )}

          {isRunning && (
            <button
              type="button"
              onClick={handleStop}
              className="flex items-center gap-1.5 px-3 py-1 bg-white hover:bg-rose-50 text-rose-600 border border-rose-300 rounded text-xs font-medium shadow-xs transition-colors"
            >
              <StopCircle className="w-3.5 h-3.5" />
              中断
            </button>
          )}

          {!isRunning && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              title="進捗バーを閉じる"
              aria-label="進捗バーを閉じる"
              className="p-1 text-slate-400 hover:text-slate-700 hover:bg-white/70 rounded transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* 直近ジョブ履歴パネル */}
      {showHistory && recentJobs.length > 0 && (
        <div className="bg-white border-b border-slate-200 px-6 py-3 shadow-md max-h-64 overflow-y-auto">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-700">このプロジェクトの直近ジョブ履歴</span>
            <button
              type="button"
              onClick={() => setShowHistory(false)}
              className="text-xs text-slate-400 hover:text-slate-600"
            >
              閉じる
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {recentJobs.slice(0, 8).map((item) => {
              const stLabel = STATUS_LABELS[item.status] || item.status;
              const badgeCls =
                item.status === 'RUNNING' || item.status === 'PENDING'
                  ? 'bg-blue-50 text-blue-700 border-blue-200'
                  : item.status === 'COMPLETED'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : item.status === 'FAILED'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200';
              return (
                <div key={item.job_id} className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold flex-shrink-0 ${badgeCls}`}>
                      {stLabel}
                    </span>
                    <span className="font-semibold text-slate-800 flex-shrink-0">
                      {JOB_TYPE_LABELS[item.type] || item.type}
                    </span>
                    <span className="text-slate-600 truncate">
                      {item.stage}
                      {item.error_message ? ` — ${item.error_message}` : ''}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 flex-shrink-0">
                    {item.updated_at || item.started_at || ''}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
