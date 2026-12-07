// Chọn kho của SDK cho các cấu hình có job claim. MERCHANT_STORE=redis (mặc định, như B1 ngày 03/11/2026) hoặc
// file: FileChannelStorage của SDK (ghi bền, khóa theo kênh qua file khóa), dùng khi không có Redis; thư mục
// MERCHANT_STORE_DIR. Campaign ngày 14/11/2026 dùng file (Docker không chạy được trên máy; 04 mục 14).
//
// Với CM (durable): mỗi lần ghi bản ghi kênh được fsync cả file lẫn thư mục trước khi trả về, nên phản hồi của request
// (vốn đợi bước ghi kho của SDK) chỉ rời server sau khi voucher đã ghi bền: rule (E), B-SR6.
// Ablation CM-noE (deferWriteMs > 0): bước ghi trả về ngay với bản ghi mới giữ trong bộ nhớ, còn việc ghi đĩa chậm
// deferWriteMs; crash trong khoảng đó làm mất voucher của phí đã phục vụ.
import { FileChannelStorage } from "@x402/evm/batch-settlement/server/file-storage";
import { RedisChannelStorage } from "@x402/evm/batch-settlement/server/redis-storage";
import type { Channel, ChannelStorage } from "@x402/evm/batch-settlement/server";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { syncDirectory, syncFile } from "../../shared/durable.js";
import { LOG_DIR } from "../../shared/config.js";
import { createLazyRedisChannelStorageClient } from "../redisChannelClient.js";

export type StorageOptions = { durable?: boolean; deferWriteMs?: number };

type UpdateResult = Awaited<ReturnType<ChannelStorage["updateChannel"]>>;

// Đường dẫn bản ghi theo đúng quy ước của FileChannelStorage: {root}/server/{channelId chữ thường}.json.
export const recordPath = (directory: string, channelId: string) => join(directory, "server", `${channelId.toLowerCase()}.json`);

// Kho file có fsync (và, nếu deferWriteMs > 0, ghi đĩa trễ cho ablation CM-noE). Tách riêng để test được.
export function durableFileStorage(directory: string, deferWriteMs = 0): ChannelStorage {
  const files = new FileChannelStorage({ directory });
  let prepared: Promise<void> | undefined;
  const prepare = async () => {
    await mkdir(join(directory, "server"), { recursive: true });
    await syncDirectory(dirname(directory));
    await syncDirectory(directory);
  };
  const persist = async (id: string, update: (c: Channel | undefined) => Channel | undefined): Promise<UpdateResult> => {
    await (prepared ??= prepare());
    const result = await files.updateChannel(id, update);
    if (result.status === "updated") await syncFile(recordPath(directory, id));
    if (result.status !== "unchanged") await syncDirectory(join(directory, "server"));
    return result;
  };
  if (deferWriteMs <= 0) return { get: id => files.get(id), list: () => files.list(), updateChannel: persist };

  const overlay = new Map<string, Channel | null>(); // null: đã xóa, chưa ghi đĩa
  return {
    get: async id => {
      const k = id.toLowerCase();
      return overlay.has(k) ? overlay.get(k) ?? undefined : files.get(id);
    },
    list: async () => {
      const merged = new Map((await files.list()).map(c => [c.channelId.toLowerCase(), c] as const));
      for (const [k, v] of overlay) if (v) merged.set(k, v); else merged.delete(k);
      return [...merged.values()];
    },
    updateChannel: async (id, update) => {
      const k = id.toLowerCase();
      const current = overlay.has(k) ? overlay.get(k) ?? undefined : await files.get(id);
      const next = update(current);
      if (next === current) return { channel: current, status: "unchanged" } as UpdateResult;
      overlay.set(k, next ?? null);
      setTimeout(() => {
        const value = overlay.get(k);
        void persist(id, () => value ?? undefined).then(() => { if (overlay.get(k) === value) overlay.delete(k); });
      }, deferWriteMs);
      return (next ? { channel: next, status: "updated" } : { channel: undefined, status: current ? "deleted" : "unchanged" }) as UpdateResult;
    },
  };
}

export function sdkStorage(options: boolean | StorageOptions = false): { storage: ChannelStorage; close?: () => Promise<void>; kind: string } {
  const opts: StorageOptions = typeof options === "boolean" ? { durable: options } : options;
  if ((process.env.MERCHANT_STORE ?? (opts.durable ? "file" : "redis")) === "file") {
    const directory = process.env.MERCHANT_STORE_DIR ?? join(LOG_DIR, "merchant-store");
    if (!opts.durable) return { storage: new FileChannelStorage({ directory }), kind: `file:${directory}` };
    const deferWriteMs = opts.deferWriteMs ?? 0;
    return { storage: durableFileStorage(directory, deferWriteMs), kind: deferWriteMs > 0 ? `file:${directory}:defer-${deferWriteMs}ms` : `file:${directory}:fsync` };
  }
  if (opts.durable) throw new Error("CM requires MERCHANT_STORE=file for voucher and directory fsync");
  const client = createLazyRedisChannelStorageClient(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  return { storage: new RedisChannelStorage({ client }), close: () => client.disconnect(), kind: "redis" };
}
