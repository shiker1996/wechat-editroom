import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { findDocxImageItem } from "../public/src/views/docx-image-resolver.js";

const preview = fs.readFileSync(new URL("../public/src/views/preview.js", import.meta.url), "utf8");

const workspaceItems = [
  { id: "资料:01", localPath: String.raw`D:\toutiao\articles\batch\images\资料-01.png`, url: "" },
  { id: "来源:01", localPath: String.raw`D:\toutiao\articles\batch\images\来源-01.png`, url: "https://cdn.example.com/source-01.png" },
  { id: "远程:01", url: "https://cdn.example.com/remote-only.png" },
];

test("DOCX 导出能把本地 images/ 相对路径解析到未上传 CDN 的图片", () => {
  assert.equal(findDocxImageItem(workspaceItems, "images/资料-01.png")?.id, "资料:01");
  assert.equal(findDocxImageItem(workspaceItems, "./images/来源-01.png")?.id, "来源:01");
  assert.equal(findDocxImageItem(workspaceItems, "images/%E8%B5%84%E6%96%99-01.png")?.id, "资料:01");
});

test("DOCX 导出保留 CDN URL 的精确匹配，并拒绝未知或仅远程的图片", () => {
  assert.equal(findDocxImageItem(workspaceItems, "https://cdn.example.com/source-01.png")?.id, "来源:01");
  assert.equal(findDocxImageItem(workspaceItems, "images/不存在.png"), null);
  assert.equal(findDocxImageItem(workspaceItems, "https://cdn.example.com/remote-only.png"), null);
  assert.equal(findDocxImageItem(workspaceItems, ""), null);
});

test("排版预览的 DOCX 导出使用图片解析器，而不是只认 CDN URL 的旧映射", () => {
  assert.match(preview, /import \{ findDocxImageItem \} from "\.\/docx-image-resolver\.js"/);
  assert.match(preview, /let item = findDocxImageItem\(workspace\.items, src\)/);
  assert.doesNotMatch(preview, /const imagesByUrl = new Map/);
});
