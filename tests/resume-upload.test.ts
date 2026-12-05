import { describe, expect, it } from "vitest";
import { checkResumeFile, cleanResumeName, pickResumeInput, scoreFileInput, UPLOAD_ERROR_RE, UPLOAD_URL_RE, type FileInputInfo } from "@/lib/apply/resume-upload";

const input = (p: Partial<FileInputInfo>): FileInputInfo => ({ id: "", name: "", accept: ".doc,.docx,.pdf", aria: "", testids: "", container: "", ...p });

describe("resume input scoring", () => {
  it("Rippling: picks input-resume over input-cover_letter (no id/name)", () => {
    const inputs = [
      input({ testids: "input-cover_letter cover_letter field", container: "Cover letter Total 0 file selected Drop or select (.doc / .docx / .pdf)" }),
      input({ testids: "input-resume resume field", container: "Résumé* Total 0 file selected Drop or select (.doc / .docx / .pdf) The résumé will be parsed" }),
    ];
    expect(pickResumeInput(inputs)).toBe(1);
  });
  it("excludes photo, portfolio and autofill pickers unless nothing else exists", () => {
    expect(pickResumeInput([input({ container: "Autofill from resume" }), input({ container: "Resume/CV" })])).toBe(1);
    expect(pickResumeInput([input({ accept: "image/*", container: "Photo" }), input({ name: "portfolio" }), input({ container: "Upload file" })])).toBe(2);
    expect(pickResumeInput([input({ container: "Autofill with your resume" })])).toBe(0);
    expect(pickResumeInput([input({ accept: "image/png,image/jpeg", container: "Avatar" })])).toBe(-1);
  });
  it("id/name/aria saying resume wins", () => {
    expect(scoreFileInput(input({ id: "resume_file" }))).toBeGreaterThan(scoreFileInput(input({ container: "Upload" })));
  });
});

describe("resume file checks", () => {
  it("needs %PDF- and under 2 MB", () => {
    expect(checkResumeFile(Buffer.from("%PDF-1.7 ..."), "Khaja_Mujahiddin_Resume.pdf")).toBeNull();
    expect(checkResumeFile(Buffer.from("<html>"), "Khaja_Mujahiddin_Resume.pdf")).toMatch(/not a valid PDF/);
    expect(checkResumeFile(Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(2 * 1024 * 1024)]), "r.pdf")).toMatch(/over the 2 MB/);
  });
  it("clean ASCII filename", () => {
    expect(cleanResumeName("Khaja Mujahiddin Résumé (1).pdf")).toBe("Khaja_Mujahiddin_Resume_1.pdf");
    expect(cleanResumeName("Khaja_Mujahiddin_Resume.pdf")).toBe("Khaja_Mujahiddin_Resume.pdf");
  });
  it("upload URL and error patterns", () => {
    expect(UPLOAD_URL_RE.test("https://prod-rippling-us1-ats.s3.amazonaws.com/")).toBe(true);
    expect(UPLOAD_URL_RE.test("https://ats.rippling.com/api/v1/board/sparq/jobs/x/apply")).toBe(false);
    expect(UPLOAD_ERROR_RE.test("File type not supported")).toBe(true);
    expect(UPLOAD_ERROR_RE.test("Failed to upload. Try again")).toBe(true);
    expect(UPLOAD_ERROR_RE.test("Total 1 file selected")).toBe(false);
  });
});
