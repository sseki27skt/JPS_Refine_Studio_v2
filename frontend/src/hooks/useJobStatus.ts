// -*- coding: utf-8 -*-
/**
 * SSE (Server-Sent Events) + 初期フェッチ + フォールバックポーリングによる
 * リアルタイムジョブ進捗監視フック
 */
import { useState, useEffect, useRef } from 'react';
import { api } from '../api/client';
import { JobProgress } from '../types/api';

const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'STOPPED']);

export function useJobStatus(
  jobId: string | null,
  onFinished?: (job: JobProgress) => void
) {
  const [job, setJob] = useState<JobProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const onFinishedRef = useRef(onFinished);
  const latestJobRef = useRef<JobProgress | null>(null);
  const notifiedJobIdRef = useRef<string | null>(null);
  onFinishedRef.current = onFinished;

  useEffect(() => {
    if (!jobId) {
      setJob(null);
      latestJobRef.current = null;
      setIsConnected(false);
      setError(null);
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;
    let eventSource: EventSource | null = null;

    const cleanup = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      setIsConnected(false);
    };

    const applyUpdate = (data: JobProgress, allowFinishCallback: boolean) => {
      if (cancelled || !data?.job_id) return;
      const prevStatus = latestJobRef.current?.status;
      latestJobRef.current = data;
      setJob(data);
      setError(null);

      if (TERMINAL_STATUSES.has(data.status)) {
        cleanup();
        // 実行中から終端へ遷移した場合のみコールバック発火（リロード復元した過去完了ジョブでの無駄な再描画を防止）
        if (
          allowFinishCallback &&
          notifiedJobIdRef.current !== data.job_id &&
          (prevStatus === 'RUNNING' || prevStatus === 'PENDING' || prevStatus === undefined)
        ) {
          notifiedJobIdRef.current = data.job_id;
          if (onFinishedRef.current) {
            onFinishedRef.current(data);
          }
        }
      }
    };

    // 1. まず即時 REST 取得して初期状態を表示（SSE 接続待ちの空白時間をなくす）
    api.getJob(jobId)
      .then((initial) => {
        if (cancelled) return;
        const alreadyTerminal = TERMINAL_STATUSES.has(initial.status);
        if (alreadyTerminal) {
          notifiedJobIdRef.current = initial.job_id;
        }
        applyUpdate(initial, false);
        if (alreadyTerminal) return;

        // 2. 実行中であれば SSE 接続を開始
        eventSource = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);

        eventSource.onopen = () => {
          if (!cancelled) {
            setIsConnected(true);
            setError(null);
          }
        };

        eventSource.addEventListener('progress', (e) => {
          try {
            const data: JobProgress = JSON.parse(e.data);
            applyUpdate(data, true);
          } catch (err) {
            console.error('Failed to parse SSE progress data:', err);
          }
        });

        eventSource.addEventListener('done', (e) => {
          try {
            const data = JSON.parse(e.data);
            const finalJob: JobProgress | null =
              data?.job_id && data?.status ? data : latestJobRef.current;
            if (finalJob) {
              applyUpdate(finalJob, true);
            }
          } catch (err) {
            console.error('Failed to parse SSE done data:', err);
          }
        });

        eventSource.onerror = () => {
          if (!cancelled) {
            setIsConnected(false);
          }
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
        };

        // 3. 安全ポーリング（2秒間隔）：SSE が途切れても確実に最新進捗と完了を検知
        pollTimer = window.setInterval(() => {
          if (cancelled) return;
          api.getJob(jobId)
            .then((polled) => applyUpdate(polled, true))
            .catch(() => {
              // 一時的な通信エラー時は次周期で再試行
            });
        }, 2000);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.message || 'ジョブ状態の取得に失敗しました');
        }
      });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [jobId]);

  return { job, error, isConnected };
}
