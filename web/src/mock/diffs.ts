import { file, hunk } from '../format'
import type { ChangedFile } from '../types'

// ledger-api：/v1/invoices 改为游标分页。
export const ledgerDiff: ChangedFile[] = [
  file('app/services/pagination.py', 'A', [
    hunk(0, 1, `
+ import base64
+ import json
+ from dataclasses import dataclass
+
+
+ @dataclass(frozen=True)
+ class Cursor:
+     created_at: str
+     id: int
+
+
+ def encode_cursor(cursor: Cursor) -> str:
+     raw = json.dumps({"c": cursor.created_at, "i": cursor.id}).encode()
+     return base64.urlsafe_b64encode(raw).decode().rstrip("=")
+
+
+ def decode_cursor(token: str) -> Cursor:
+     padded = token + "=" * (-len(token) % 4)
+     data = json.loads(base64.urlsafe_b64decode(padded))
+     return Cursor(created_at=data["c"], id=int(data["i"]))`),
  ]),
  file('app/routes/invoices.py', 'M', [
    hunk(1, 1, `
  from fastapi import APIRouter, Query
+ from app.services.pagination import Cursor, decode_cursor, encode_cursor
  from app.services.invoices import InvoiceRepo
`),
    hunk(14, 15, `
  @router.get("/v1/invoices")
- def list_invoices(page: int = Query(1, ge=1), size: int = Query(50, le=200)):
-     rows = repo.list(offset=(page - 1) * size, limit=size)
-     return {"items": rows, "page": page}
+ def list_invoices(
+     cursor: str | None = None,
+     page: int | None = Query(None, ge=1, deprecated=True),
+     size: int = Query(50, le=200),
+ ):
+     if page is not None:
+         rows = repo.list(offset=(page - 1) * size, limit=size)
+         return {"items": rows, "page": page, "next_cursor": _next(rows, size)}
+     after = decode_cursor(cursor) if cursor else None
+     rows = repo.list_after(after, limit=size)
+     return {"items": rows, "next_cursor": _next(rows, size)}
+
+
+ def _next(rows, size):
+     if len(rows) < size:
+         return None
+     last = rows[-1]
+     return encode_cursor(Cursor(created_at=last.created_at.isoformat(), id=last.id))`, 'def list_invoices'),
  ]),
  file('app/services/invoices.py', 'M', [
    hunk(1, 1, `
  from sqlalchemy.orm import Session
+ from sqlalchemy import tuple_
  from app.models import Invoice`),
    hunk(31, 32, `
      def list(self, offset: int, limit: int):
          return self.q.order_by(Invoice.created_at, Invoice.id).offset(offset).limit(limit).all()
+
+     def list_after(self, after, limit: int):
+         q = self.q.order_by(Invoice.created_at, Invoice.id)
+         if after is not None:
+             q = q.filter(tuple_(Invoice.created_at, Invoice.id) > (after.created_at, after.id))
+         return q.limit(limit).all()`, 'class InvoiceRepo'),
  ]),
  file('tests/test_invoices_pagination.py', 'A', [
    hunk(0, 1, `
+ from app.services.pagination import Cursor, decode_cursor, encode_cursor
+
+
+ def test_cursor_round_trip():
+     c = Cursor(created_at="2026-11-01T08:00:00", id=42)
+     assert decode_cursor(encode_cursor(c)) == c
+
+
+ def test_cursor_pages_do_not_overlap(client, seed_invoices):
+     first = client.get("/v1/invoices?size=2").json()
+     second = client.get(f"/v1/invoices?size=2&cursor={first['next_cursor']}").json()
+     assert {i["id"] for i in first["items"]}.isdisjoint(i["id"] for i in second["items"])
+
+
+ def test_legacy_page_param_still_works(client, seed_invoices):
+     body = client.get("/v1/invoices?page=2&size=2").json()
+     assert body["page"] == 2 and len(body["items"]) == 2`),
  ]),
  file('docs/api.md', 'M', [
    hunk(40, 40, `
  ### GET /v1/invoices

- 参数：\`page\`（从 1 开始）、\`size\`（默认 50，最大 200）。
+ 参数：\`cursor\`（上一页返回的 \`next_cursor\`）、\`size\`（默认 50，最大 200）。
+
+ \`page\` 参数已弃用，将在 v3.0 移除；传入时仍按偏移分页返回。`, '## 发票'),
  ]),
  file('CHANGELOG.md', 'M', [
    hunk(1, 1, `
  ## Unreleased
+
+ - \`GET /v1/invoices\` 支持游标分页（\`cursor\` / \`next_cursor\`）；\`page\` 参数弃用。`),
  ]),
]

// console-web：只改了组件，没补测试。
export const consoleDiff: ChangedFile[] = [
  file('src/components/InvoiceTable.tsx', 'M', [
    hunk(18, 18, `
    const columns = useColumns()
-   const rows = data?.items ?? []
+   const rows = useMemo(() => (data?.items ?? []).filter((r) => !r.archived), [data])
    return (`, 'export function InvoiceTable'),
    hunk(44, 44, `
-       <EmptyState title="No invoices" />
+       <EmptyState title="No invoices yet" action={<CreateInvoiceButton />} />`),
  ]),
]

// edge-proxy：限流器改动，测试修 3 轮仍失败。
export const edgeDiff: ChangedFile[] = [
  file('internal/ratelimit/bucket.go', 'M', [
    hunk(27, 27, `
  func (b *Bucket) Allow(now time.Time) bool {
  	b.mu.Lock()
  	defer b.mu.Unlock()
- 	b.refill(now)
+ 	if now.After(b.last) {
+ 		b.refill(now)
+ 	}
  	if b.tokens < 1 {`, 'func (b *Bucket) Allow'),
  ]),
  file('internal/ratelimit/bucket_test.go', 'M', [
    hunk(60, 60, `
+ func TestBucketClockSkew(t *testing.T) {
+ 	b := New(10, time.Second)
+ 	start := time.Unix(1000, 0)
+ 	b.Allow(start)
+ 	if !b.Allow(start.Add(-time.Second)) {
+ 		t.Fatal("expected request to pass under backwards clock")
+ 	}
+ }`),
  ]),
]
