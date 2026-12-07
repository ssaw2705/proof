// (K) với request nạp, nửa sau: request bị engine từ chối ở bước ghi (Engine.refuseCommit) không được nhận phản hồi 200.
// SDK 2.28 không bảo đảm điều này: x402ResourceServer.settlePayment bắt mọi lỗi của hook afterSettle (kể cả
// ErrChannelBusy mà scheme ném khi kho trả "unchanged") và vẫn trả settle thành công, nên middleware của @x402/express
// gửi phản hồi đã đệm của handler. Middleware này đặt ngay trước middleware thanh toán, nên lần res.end cuối cùng
// (sau settle) đi qua nó trước khi byte nào tới client. Nếu engine đã từ chối ghi phí của đúng voucher trong header
// (khớp channelId và chữ ký), phản hồi được thay bằng phản hồi settle thất bại như SDK dựng
// (x402HTTPResourceServer.buildSettlementFailureResponse): 402, PAYMENT-RESPONSE với success = false, thân {}.
// Client của SDK đọc phản hồi đó như settle thất bại: không cập nhật kho client, không gửi lại.
import { decodePaymentSignatureHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { Network } from "@x402/core/types";
import type { NextFunction, Request, Response } from "express";

export type TakeRefusal = (channelId: string, signature: string) => string | undefined;

export function commitRefusalGuard(take: TakeRefusal, network: Network) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.header("payment-signature") ?? req.header("x-payment");
    if (!header) return next();
    let voucher: { channelId?: string; signature?: string } | undefined;
    try {
      const p = decodePaymentSignatureHeader(header).payload as { type?: string; voucher?: { channelId?: string; signature?: string } };
      if (p.type === "deposit") voucher = p.voucher;
    } catch { /* header hỏng: để SDK trả lỗi */ }
    const channelId = voucher?.channelId, signature = voucher?.signature;
    if (!channelId || !signature) return next();
    const end = res.end.bind(res) as (...a: unknown[]) => Response;
    res.end = ((...a: unknown[]) => {
      const reason = res.statusCode < 400 ? take(channelId, signature) : undefined;
      if (!reason) return end(...a);
      // Handler /resource chỉ gọi res.json, nên header chưa gửi; nếu đã gửi thì cắt kết nối, không để 200 đi trọn.
      if (res.headersSent) return res.destroy();
      const body = "{}";
      for (const h of ["etag", "payment-response", "x-payment-response", "content-length"]) res.removeHeader(h);
      res.statusCode = 402;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("PAYMENT-RESPONSE", encodePaymentResponseHeader({
        success: false, errorReason: `x402guard_${reason}`, errorMessage: `rejected by admission control at commit: ${reason}`,
        transaction: "", network,
      }));
      res.setHeader("Content-Length", Buffer.byteLength(body));
      return end(body);
    }) as typeof res.end;
    next();
  };
}
