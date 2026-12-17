import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  writeFile,
  unlink,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { CvSegment } from "./application-policy";
import { cvProcessEnvironment } from "./cv-process-environment";
const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const packagedParser = resolve(__dirname, "..", "..", "scripts", "extract-cv.cjs");
@Injectable()
export class CvStorage {
  private activeParsers = 0;
  constructor(private readonly config: ConfigService) {}
  async extract(
    bytes: Buffer,
    mime: string,
    filename: string,
  ): Promise<{ format: "pdf" | "docx"; segments: CvSegment[] }> {
    const format = filename.toLowerCase().endsWith(".pdf")
      ? "pdf"
      : filename.toLowerCase().endsWith(".docx")
        ? "docx"
        : null;
    if (
      !format ||
      mime !== MIME[format] ||
      bytes.length < 10 ||
      bytes.length > 5 * 1024 * 1024 ||
      (format === "pdf"
        ? !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))
        : !bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])))
    )
      throw new BadRequestException({
        code: "CV_FILE_INVALID",
        message: "Chỉ nhận PDF hoặc DOCX đúng định dạng, tối đa 5 MB.",
      });
    const segments = await this.parse(bytes, format, (value): value is CvSegment[] =>
      Array.isArray(value) && value.every((segment) => segment && typeof segment.ref === "string" && typeof segment.text === "string"),
    );
    return { format, segments };
  }

  countPdfPages(bytes: Buffer): Promise<number> {
    return this.parse(bytes, "pdf", (value): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 100,
      true,
    );
  }

  private async parse<T>(bytes: Buffer, format: "pdf" | "docx", valid: (value: unknown) => value is T, countPages = false): Promise<T> {
    const setting=(key:string,fallback:number,min:number,max:number)=>{const value=Number(this.config.get(key,fallback));if(!Number.isSafeInteger(value)||value<min||value>max)throw new ServiceUnavailableException({code:'CV_EXTRACTOR_CONFIGURATION',message:'Bộ đọc CV chưa có cấu hình tài nguyên hợp lệ.'});return value;};
    const maximum=setting('CV_PARSER_MAX_CONCURRENT',2,1,16),heap=setting('CV_PARSER_HEAP_MB',128,64,1024),timeout=setting('CV_PARSER_TIMEOUT_MS',20000,1000,120000),outputLimit=setting('CV_PARSER_MAX_OUTPUT_BYTES',512000,1024,4194304);
    if (this.activeParsers >= maximum)
      throw new ServiceUnavailableException({
        code: "CV_EXTRACTOR_BUSY",
        message: "Bộ đọc CV đang bận. Vui lòng chờ rồi gửi lại.",
      });
    this.activeParsers++;
    try {
      const parser = existsSync(packagedParser)
        ? packagedParser
        : resolve(global.process.cwd(), "scripts", "extract-cv.cjs");
      return await new Promise<T>(
        (resolveResult, reject) => {
          const process = spawn(
            global.process.execPath,
            [
              `--max-old-space-size=${heap}`,
              parser,
            ],
            {
              env: cvProcessEnvironment(global.process.env),
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: true,
            },
          );
          let result = "",
            settled = false;
          const fail = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            process.kill();
            reject(
              new BadRequestException({
                code: "CV_EXTRACTION_FAILED",
                message:
                  "Không đọc được CV hoặc tài liệu vượt giới hạn. Hãy xuất lại PDF có văn bản hoặc DOCX.",
              }),
            );
          };
          const timer = setTimeout(fail, timeout);
          timer.unref();
          process.on("error", fail);
          process.stdin.on("error", fail);
          process.stderr.on("data", () => undefined);
          process.stdout.setEncoding("utf8");
          process.stdout.on("data", (chunk: string) => {
            result += chunk;
            if (Buffer.byteLength(result) > outputLimit) fail();
          });
          process.on("close", (code) => {
            if (settled) return;
            if (code !== 0) return fail();
            try {
              const parsed: unknown = JSON.parse(result);
              if (!valid(parsed)) return fail();
              settled = true;
              clearTimeout(timer);
              resolveResult(parsed);
            } catch {
              fail();
            }
          });
          process.stdin.end(
            JSON.stringify({ format, countPages, bytes: bytes.toString("base64") }),
          );
        },
      );
    } finally {
      this.activeParsers--;
    }
  }
  private async directory() {
    const workspace = resolve(global.process.cwd(), ".runtime"),
      root = resolve(
        this.config.get<string>("CV_STORAGE_DIR", "").trim() ||
          join(workspace, "cv"),
      );
    // Project deployment may configure a project root, never an arbitrary C: upload directory.
    const allowed = resolve(
      this.config.get<string>("PROJECT_STORAGE_ROOT", global.process.cwd()),
    );
    const rel = relative(allowed, root);
    if (!rel || rel.startsWith("..") || isAbsolute(rel))
      throw Error("CV_STORAGE_OUTSIDE_PROJECT");
    await mkdir(root, { recursive: true });
    const actual = await realpath(root),
      resolvedAllowed = await realpath(allowed),
      actualRel = relative(resolvedAllowed, actual);
    if (
      (await lstat(root)).isSymbolicLink() ||
      !actualRel ||
      actualRel.startsWith("..") ||
      isAbsolute(actualRel)
    )
      throw Error("CV_STORAGE_OUTSIDE_PROJECT");
    return actual;
  }
  async save(bytes: Buffer) {
    const id = randomUUID(),
      directory = await this.directory();
    await writeFile(join(directory, id), bytes, { flag: "wx", mode: 0o600 });
    return { id, sha256: createHash("sha256").update(bytes).digest("hex") };
  }
  private async path(id: string) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error("CV_ID_INVALID");
    const path = join(await this.directory(), id.toLowerCase());
    if ((await lstat(path)).isSymbolicLink()) throw Error("CV_LINK_INVALID");
    return path;
  }
  async read(id: string) {
    return readFile(await this.path(id));
  }
  async remove(id: string) {
    await unlink(await this.path(id));
  }
}
