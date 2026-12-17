import { CvStorage } from "./cv-storage";
import { ConfigService } from "@nestjs/config";
import { once } from "node:events";
import PDFDocument from "pdfkit";
import { cvProcessEnvironment } from "./cv-process-environment";
describe("private CV intake", () => {
  const storage = new CvStorage(new ConfigService());
  it("only retains allowlisted OS variables and uses the converter scratch directory", () => {
    const parent = { PATH: "tool-path", SYSTEMROOT: "os-dir", TEMP: "project-temp", JWT_SECRET: "dummy", NODE_OPTIONS: "dummy", DB_PASSWORD: "dummy" };
    expect(cvProcessEnvironment(parent)).toEqual({ PATH: "tool-path", SYSTEMROOT: "os-dir", TEMP: "project-temp" });
    expect(cvProcessEnvironment(parent, "converter-temp")).toEqual({
      PATH: "tool-path", SYSTEMROOT: "os-dir", TMPDIR: "converter-temp", TEMP: "converter-temp", TMP: "converter-temp",
    });
  });
  it("extracts a readable PDF using the restricted subprocess environment from another working directory", async () => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    const ended = once(doc, "end");
    doc.text("Fixture profile and project experience").end();
    await ended;
    const cwd = jest.spyOn(process, "cwd").mockReturnValue(__dirname);
    try {
      await expect(storage.extract(Buffer.concat(chunks), "application/pdf", "cv.pdf")).resolves.toEqual({
        format: "pdf",
        segments: [{ ref: "page:1", text: "Fixture profile and project experience" }],
      });
    } finally {
      cwd.mockRestore();
    }
  });
  it("rejects oversize, unsupported MIME, disguised file and unsafe format before parsing", async () => {
    for (const [buffer, mime, name] of [
      [Buffer.alloc(5 * 1024 * 1024 + 1), "application/pdf", "cv.pdf"],
      [Buffer.from("<script>bad</script>"), "application/pdf", "cv.pdf"],
      [Buffer.from("%PDF-1.7\n"), "image/png", "cv.pdf"],
      [
        Buffer.from("PK\x03\x04not-docx"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "cv.docm",
      ],
    ] as const)
      await expect(storage.extract(buffer, mime, name)).rejects.toThrow();
  });
  it("does not accept malformed PDF as readable evidence", async () => {
    await expect(
      storage.extract(
        Buffer.from("%PDF-1.7\nmalformed"),
        "application/pdf",
        "cv.pdf",
      ),
    ).rejects.toThrow();
  });
  it("bounds concurrent parsers instead of spawning an unbounded number of processes", async () => {
    const bytes = Buffer.from("%PDF-1.7\nmalformed");
    const one = storage
      .extract(bytes, "application/pdf", "cv.pdf")
      .catch((error) => error);
    const two = storage
      .extract(bytes, "application/pdf", "cv.pdf")
      .catch((error) => error);
    await expect(
      storage.extract(bytes, "application/pdf", "cv.pdf"),
    ).rejects.toMatchObject({ response: { code: "CV_EXTRACTOR_BUSY" } });
    await Promise.allSettled([one, two]);
  });
  it('honors a configured single parser and releases the slot after extraction fails',async()=>{
    const bounded=new CvStorage(new ConfigService({CV_PARSER_MAX_CONCURRENT:1})),bytes=Buffer.from('%PDF-1.7\nmalformed');
    const first=bounded.extract(bytes,'application/pdf','fixture.pdf').catch(error=>error);
    await expect(bounded.extract(bytes,'application/pdf','fixture.pdf')).rejects.toMatchObject({response:{code:'CV_EXTRACTOR_BUSY'}});await first;
    await expect(bounded.extract(bytes,'application/pdf','fixture.pdf')).rejects.toMatchObject({response:{code:'CV_EXTRACTION_FAILED'}});
  });
  it.each([{CV_PARSER_MAX_CONCURRENT:0},{CV_PARSER_HEAP_MB:63},{CV_PARSER_TIMEOUT_MS:0},{CV_PARSER_MAX_OUTPUT_BYTES:100}])('rejects unsafe parser resource configuration before spawning: %j',async limits=>{
    await expect(new CvStorage(new ConfigService(limits)).extract(Buffer.from('%PDF-1.7\nfixture'),'application/pdf','fixture.pdf')).rejects.toMatchObject({response:{code:'CV_EXTRACTOR_CONFIGURATION'}});
  });
});
