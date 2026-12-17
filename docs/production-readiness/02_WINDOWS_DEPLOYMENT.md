# Windows production deployment

Trạng thái: bộ script/config đang được qualification trên development; cài service, reboot, GPU/inference và public HTTPS phải kiểm chứng trên Windows Server thật. Không cài Ollama hoặc model trên development.

## Chuẩn bị release

1. Chốt cặp commit FE/BE, chạy CI và regression; giữ hai build trước để rollback. Không build trực tiếp đè release đang chạy.
2. Dùng Node phiên bản trong repository, SQL Server/TLS, private storage, secrets và grader phù hợp. Source, project-local npm/tool caches, SQL files, uploads, model storage, logs, backup nằm dưới project root theo AGENTS.md.
3. Trong workspace hiện tại, mỗi PowerShell build/test/npm process chạy `manual-runtime/Use-ProjectStorage.ps1` trước. Release cũng có helper portable `deploy/windows/Use-ReleaseStorage.ps1` và `scripts/project-storage.cjs`, không phụ thuộc thư mục tool ngoài repository. Dùng `npm ci` từ lockfile, không global install. BE: `npm run build`; FE: `VINTERN_STANDALONE=1`, `npm run build`; copy `.next/standalone`, static và public vào release package theo Next standalone contract. `NEXT_PUBLIC_API_BASE_URL` là build-time value, cần HTTPS endpoint đúng môi trường.
4. Cài Ollama từ nguồn chính thức trên server, đặt `OLLAMA_MODELS` và TEMP/TMP dưới project trước khi tải model. Dùng local-only/cloud-disabled service config. Không dùng một model `*-cloud` hay local alias trỏ remote. Chỉ tải model sau khi kiểm tra hardware/license và dung lượng.
5. Tạo private API/web/Ollama env files, không commit; hạn chế ACL cho administrator và service identity. Dedicated service identity chỉ có quyền đọc release, ghi thư mục runtime/upload/log cần thiết; DB account không sysadmin. Không dùng admin desktop session để giữ app chạy.

## Service scripts

`V-INTERN-BE/deploy/windows/Start-VInternService.ps1` đọc manifest + literal env assignments; không execute env text. API bắt buộc production/Ollama/local-only/mock-disabled, tracing tự động tắt, bind loopback. Web standalone bind loopback. Ollama là optional service với explicit production approval, model/temp storage dưới project; chỉ cho `serve`, không `pull`.

Sao chép `release-manifest.example.json` thành file private dưới project, điền **hai commit hash 40 ký tự**, executable, build entrypoints, workingDirectory, env file. Manifest là allowlisted operator input, chỉ admin được sửa. Generator không tự cài dịch vụ:

```powershell
& .\manual-runtime\Use-ProjectStorage.ps1
& .\V-INTERN-BE\deploy\windows\New-VInternServiceConfiguration.ps1 `
  -Manifest '<project>\private\release-manifest.json' `
  -OutputDirectory '<project>\services\release-id' `
  -PowerShellExecutable '<existing-pwsh.exe>' `
  -StorageRoot '<absolute-project-root>'
```

Đặt `PROJECT_STORAGE_ROOT` cùng root với `-StorageRoot`; có thể lưu release builds trong các thư mục version dưới root và giữ runtime/private data ở root chung. Node CLI nhận biến này từ process environment. Package BE phải gồm dist, runtime dependencies, scripts và deploy/windows; không chỉ copy dist rồi bỏ các deployment helpers.

Generator tạo XML WinSW Automatic + delayed auto-start, bounded rolling logs, restart delay và 45s stop timeout. Default identity `NT AUTHORITY\LocalService`, không LocalSystem. Dùng WinSW binary từ official release, xác minh checksum/signature, lưu dưới project; đặt binary cùng tên XML, operator chạy install/start bằng quyền quản trị. Không đưa service password vào source. Chưa cài hay chạy service trong qualification development.

SQL Server và Ollama phải sẵn sàng theo startup policy; AI offline không làm chết non-AI app. DB unavailable vẫn làm readiness fail. Cần giám sát restart loop; restart vô hạn không thay thế incident alert hoặc disk/memory monitoring.

## HTTPS và private services

Native Windows có thể dùng IIS + ARR/URL Rewrite hiện hữu; `iis-web.config.example` chỉ là routing template tới API8080/web3001 loopback. Operator phải cài/kiểm chứng IIS modules, bật ARR reverse proxy, cấu hình HTTPS certificate/binding, preserve host, forwarded headers, request/body/timeouts, WebSocket/SSE nếu dùng. Template chưa phải public HTTPS qualification.

Docker deployment tiếp tục dùng compose/nginx đã có. Không trộn loopback của native host với localhost trong container. SQL/Ollama/grader không publish Internet; firewall chỉ cho edge HTTPS443 và administration network cần thiết. TLS SQL production phải validate certificate. Grader tách khỏi API, job code untrusted không chạy dưới account API/SQL/Ollama.

## Migrations và rollback

Backup/verify trước, pause intake nếu cần, đợi hoặc reconcile unknown inference; apply additive migrations từ qualified BE release bằng operator account. App runtime `synchronize=false`, không tự chạy schema migration mỗi boot.

Migrations56/57 thêm admission tables/index/correlation; down57 chặn khi còn correlation/dispatched evidence. Rollback ưu tiên **flag/provider config + cặp release trước**, giữ additive schema/evidence. Không drop ledger/checkpoint để đạt rollback. Nếu dữ liệu/schema không tương thích, restore vào DB khác rồi diễn tập chuyển connection; không `WITH REPLACE` trên primary. FE/BE phải rollback cùng compatibility contract.

## Backup và restore

`scripts/backup-local-sql.cjs`: COPY_ONLY + CHECKSUM bằng app/operator SQL connection; restore chỉ tên `VIntern_RestoreTest_*` mới, không drop/replace. App thiếu CREATE DATABASE/VERIFY permission là đúng least privilege; không cấp sysadmin để chạy app.

`deploy/windows/Backup-VInternSql.ps1`: native SQL host, Windows integrated operator login, private paths, CHECKSUM + SHA256 + VERIFYONLY, optional fresh synthetic restore. Default physical check ít RAM (`PHYSICAL_ONLY,TABLOCK,MAXDOP=1`), `-FullCheck` cho full DBCC trên server đủ tài nguyên. Phân biệt hai mức kiểm tra trong báo cáo; command timeout180s, không nới quyền app.

Qualification 03/12 đã tạo backup synthetic, verify checksum, restore mới và kiểm tra physical; artifact giữ dưới `.runtime/production-readiness-20261203/backup-rehearsal`. Đây không phải diễn tập off-host disaster recovery. Cần backup cả uploads/private evidence/secrets được mã hóa, kiểm tra consistency point và giữ bản off-host do operator cấu hình. Không tự purge backup; chưa chốt RPO/RTO số giờ/phút khi chưa đo và chưa có retention policy.

## Gate trước go-live

Connectivity/model metadata → bounded inference probe → human-reviewed CV/interview/code quality fixtures → controlled concurrency ladder → sustained mixed workload → failure/cancel/worker-crash/restart → backup/restore + release rollback → reboot và không đăng nhập desktop → HTTPS/RBAC/privacy checks.

Không lấy số user đăng nhập, số request/giây, số job queued và concurrency inference làm cùng một số. Chưa đủ dữ liệu để công bố 1.000/10.000 người dùng đồng thời. Chỉ tăng concurrency sau benchmark server thật, giữ RAM/VRAM/SQL/latency headroom và stop conditions.

Official references: [Ollama Windows](https://docs.ollama.com/windows), [Ollama API](https://docs.ollama.com/api/generate), [WinSW XML configuration](https://github.com/winsw/winsw/blob/v3/docs/xml-config-file.md), [SQL restore verification](https://learn.microsoft.com/en-us/sql/t-sql/statements/restore-statements-verifyonly-transact-sql).
