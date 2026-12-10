# -*- coding: utf-8 -*-
"""
JPS Refine Studio - 非同期ジョブマネージャー (JobManager)
SPARQL全件取得、LLMバッチ推論、ルール一括適用等の長時間タスクを管理し、
Server-Sent Events (SSE) でリアルタイムに進捗をストリーミング配信します。
"""
import os
import json
import time
import uuid
import asyncio
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Dict, Any, Optional, Set, Tuple, AsyncGenerator
from collections import defaultdict

from ..schemas.job import JobProgress, JobStatus
from ..config import WORKSPACES_DIR
from ..modules.logger import logger


class JobManager:
    """
    非同期ジョブ制御とSSE配信を司るマネージャー
    """
    def __init__(self):
        self._jobs: Dict[str, JobProgress] = {}
        self._active_workspace_jobs: Dict[str, str] = {}  # workspace_id -> current active job_id
        self._stop_requested: Set[str] = set()
        # (event_loop, asyncio.Queue) の組を保持し、ワーカースレッドから安全に通知
        self._subscribers: Dict[str, Set[Tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = defaultdict(set)
        self._executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="jps_worker")
        self._lock = threading.RLock()
        self.load_persisted_jobs()

    def load_persisted_jobs(self, workspaces_root: Optional[str] = None) -> int:
        """
        起動時に各ワークスペース配下の job_status_*.json から過去ジョブを復元。
        サーバー再起動前に PENDING / RUNNING のまま終了していたジョブは安全に STOPPED へ回復。
        """
        root_dir = str(workspaces_root or WORKSPACES_DIR)
        if not os.path.exists(root_dir):
            return 0

        loaded = 0
        for ws_entry in os.listdir(root_dir):
            data_dir = os.path.join(root_dir, ws_entry, "data")
            if not os.path.isdir(data_dir):
                continue
            for fname in os.listdir(data_dir):
                if not (fname.startswith("job_status_") and fname.endswith(".json")):
                    continue
                fpath = os.path.join(data_dir, fname)
                try:
                    with open(fpath, "r", encoding="utf-8") as f:
                        raw = json.load(f)
                    job_id = raw.get("job_id")
                    if not job_id:
                        continue
                    raw_status = raw.get("status", "IDLE")
                    try:
                        status_enum = JobStatus(raw_status)
                    except ValueError:
                        status_enum = JobStatus.STOPPED

                    recovered = False
                    error_msg = raw.get("error_message")
                    stage = raw.get("stage", "")
                    if status_enum in (JobStatus.PENDING, JobStatus.RUNNING):
                        status_enum = JobStatus.STOPPED
                        stage = "サーバー再起動により中断"
                        error_msg = "サーバー再起動により処理が中断されました。必要に応じて再開してください。"
                        recovered = True

                    job = JobProgress(
                        job_id=job_id,
                        workspace_id=ws_entry,
                        type=raw.get("type", fname.replace("job_status_", "").replace(".json", "")),
                        stage=stage,
                        status=status_enum,
                        current=int(raw.get("processed_count", 0) or 0),
                        total=int(raw.get("total_target", 0) or 0),
                        percentage=float(raw.get("percentage", 0.0) or 0.0),
                        eta_seconds=raw.get("eta_seconds"),
                        error_message=error_msg,
                        started_at=raw.get("started_at"),
                        updated_at=raw.get("updated_at")
                    )
                    with self._lock:
                        self._jobs[job_id] = job
                    if recovered:
                        self._persist_job_status(job, workspaces_root=root_dir)
                    loaded += 1
                except Exception as e:
                    logger.warning(f"[JobManager] 永続化ジョブ読込スキップ ({fpath}): {e}")
        return loaded

    def get_job(self, job_id: str) -> Optional[JobProgress]:
        with self._lock:
            return self._jobs.get(job_id)

    def get_active_job_for_workspace(self, workspace_id: str) -> Optional[JobProgress]:
        with self._lock:
            job_id = self._active_workspace_jobs.get(workspace_id)
            if job_id:
                job = self._jobs.get(job_id)
                if job and job.status in (JobStatus.PENDING, JobStatus.RUNNING):
                    return job
        return None

    def list_jobs(self, workspace_id: Optional[str] = None) -> list[JobProgress]:
        with self._lock:
            jobs = list(self._jobs.values())
        if workspace_id:
            jobs = [j for j in jobs if j.workspace_id == workspace_id]
        jobs.sort(key=lambda j: j.updated_at or "", reverse=True)
        return jobs

    def create_job(self, workspace_id: str, job_type: str, stage: str = "開始準備中", total: int = 0) -> JobProgress:
        """新規ジョブを作成して登録"""
        job_id = f"job_{job_type}_{int(time.time())}_{uuid.uuid4().hex[:6]}"
        now_str = time.strftime("%Y-%m-%d %H:%M:%S")

        job = JobProgress(
            job_id=job_id,
            workspace_id=workspace_id,
            type=job_type,
            stage=stage,
            status=JobStatus.PENDING,
            current=0,
            total=total,
            percentage=0.0,
            eta_seconds=None,
            started_at=now_str,
            updated_at=now_str
        )
        with self._lock:
            self._jobs[job_id] = job
            self._active_workspace_jobs[workspace_id] = job_id
        self._persist_job_status(job)
        return job

    def update_progress(
        self,
        job_id: str,
        current: Optional[int] = None,
        total: Optional[int] = None,
        stage: Optional[str] = None,
        status: Optional[JobStatus] = None,
        eta_seconds: Optional[int] = None,
        error_message: Optional[str] = None,
        extra_data: Optional[Dict[str, Any]] = None
    ):
        """スレッドセーフに進捗を更新し、全SSEサブスクライバーへ安全にブロードキャスト"""
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return

            now_str = time.strftime("%Y-%m-%d %H:%M:%S")
            if current is not None:
                job.current = current
            if total is not None:
                job.total = total
            if stage is not None:
                job.stage = stage
            if status is not None:
                job.status = status
            if eta_seconds is not None:
                job.eta_seconds = eta_seconds
            if error_message is not None:
                job.error_message = error_message
            if extra_data is not None:
                job.extra_data = extra_data

            if job.total > 0:
                job.percentage = round(min(100.0, (job.current / job.total) * 100.0), 1)

            job.updated_at = now_str
            data_json = job.model_dump_json()
            subscribers = list(self._subscribers.get(job_id, []))

        self._persist_job_status(job)

        # イベントループ経由でスレッドセーフに SSE キューへプッシュ
        for loop, q in subscribers:
            try:
                if not loop.is_closed():
                    loop.call_soon_threadsafe(q.put_nowait, data_json)
            except Exception:
                pass

    def request_stop(self, job_id: str) -> bool:
        """ジョブ中断を要求"""
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job.status not in (JobStatus.PENDING, JobStatus.RUNNING):
                return False
            self._stop_requested.add(job_id)
        self.update_progress(
            job_id,
            status=JobStatus.STOPPED,
            stage="中断リクエスト受信済み",
            error_message="ユーザーにより処理が中断されました。"
        )
        logger.info(f"[JobManager] ジョブ中断リクエスト: {job_id}")
        return True

    def should_stop(self, job_id: str) -> bool:
        """ワーカー側から定期的に中断フラグをポーリング"""
        with self._lock:
            return job_id in self._stop_requested

    async def subscribe(self, job_id: str) -> AsyncGenerator[str, None]:
        """
        SSEクライアント用の非同期ジェネレータ。
        ジョブの最新状態を即時送信し、以後更新があるたびにイベントを配信。
        """
        loop = asyncio.get_running_loop()
        q: asyncio.Queue = asyncio.Queue()
        entry = (loop, q)
        with self._lock:
            self._subscribers[job_id].add(entry)
            current_job = self._jobs.get(job_id)

        try:
            # 接続直後に現在の最新状態を1回送信
            if current_job:
                yield f"event: progress\ndata: {current_job.model_dump_json()}\n\n"
                if current_job.status in (JobStatus.COMPLETED, JobStatus.STOPPED, JobStatus.FAILED):
                    yield f"event: done\ndata: {current_job.model_dump_json()}\n\n"
                    return

            while True:
                # キューから進捗メッセージを待機（最大15秒でハートビート）
                try:
                    data = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"event: progress\ndata: {data}\n\n"

                    # 終了ステータスの場合はストリームを終了
                    parsed = json.loads(data)
                    if parsed.get("status") in ("COMPLETED", "STOPPED", "FAILED"):
                        yield f"event: done\ndata: {data}\n\n"
                        break
                except asyncio.TimeoutError:
                    # ハートビート送信（接続維持用）
                    yield f": heartbeat {time.time()}\n\n"
                    # ジョブがすでに終了しているか再確認
                    job = self.get_job(job_id)
                    if job and job.status in (JobStatus.COMPLETED, JobStatus.STOPPED, JobStatus.FAILED):
                        yield f"event: done\ndata: {job.model_dump_json()}\n\n"
                        break
        finally:
            with self._lock:
                self._subscribers[job_id].discard(entry)

    def run_in_background(self, job_id: str, target_func, *args, **kwargs):
        """別スレッドで同期関数を実行し、完了・エラーを自動キャッチ"""
        def _wrapper():
            job = self.get_job(job_id)
            if not job:
                return
            self.update_progress(job_id, status=JobStatus.RUNNING)
            try:
                target_func(
                    *args,
                    progress_callback=lambda cur, tot=None, stg=None, eta=None: self.update_progress(
                        job_id, current=cur, total=tot, stage=stg, eta_seconds=eta
                    ),
                    should_stop=lambda: self.should_stop(job_id),
                    **kwargs
                )
                if not self.should_stop(job_id):
                    latest = self.get_job(job_id)
                    self.update_progress(
                        job_id,
                        status=JobStatus.COMPLETED,
                        stage=latest.stage if (latest and "完了" in latest.stage) else "完了",
                        current=latest.total if (latest and latest.total > 0) else (latest.current if latest else 0),
                        eta_seconds=0
                    )
            except Exception as e:
                logger.error(f"[JobManager] ジョブ実行時エラー ({job_id}): {e}", exc_info=True)
                self.update_progress(
                    job_id,
                    status=JobStatus.FAILED,
                    stage="エラー終了",
                    error_message=str(e)
                )
            finally:
                with self._lock:
                    self._stop_requested.discard(job_id)

        self._executor.submit(_wrapper)

    def _persist_job_status(self, job: JobProgress, workspaces_root: Optional[str] = None):
        """ワークスペース内へジョブ種別ごとに永続化（sparql_fetchのみfetch_job_status.jsonにも同期）"""
        try:
            root_dir = str(workspaces_root or WORKSPACES_DIR)
            ws_dir = os.path.join(root_dir, job.workspace_id, "data")
            os.makedirs(ws_dir, exist_ok=True)
            status_dict = {
                "job_id": job.job_id,
                "status": job.status.value,
                "stage": job.stage,
                "total_target": job.total,
                "processed_count": job.current,
                "percentage": job.percentage,
                "eta_seconds": job.eta_seconds,
                "error_message": job.error_message,
                "started_at": job.started_at,
                "updated_at": job.updated_at,
                "type": job.type
            }
            target_files = [os.path.join(ws_dir, f"job_status_{job.type}.json")]
            if job.type == "sparql_fetch":
                target_files.append(os.path.join(ws_dir, "fetch_job_status.json"))

            for status_file in target_files:
                tmp = f"{status_file}.{threading.get_ident()}_{time.time_ns()}.tmp"
                with open(tmp, 'w', encoding='utf-8') as f:
                    json.dump(status_dict, f, ensure_ascii=False, indent=2)
                os.replace(tmp, status_file)
        except Exception:
            pass


# グローバルシングルトン
job_manager = JobManager()
