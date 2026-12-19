import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildPandocArgs,
  cleanupTempFiles,
  loadConfig,
  resolveOptions,
  runPandoc
} from "../src/index.js";

test("resolveOptions uses generic default preset", () => {
  const options = resolveOptions();

  assert.equal(options.preset, "default");
  assert.equal(options.pdfEngine, "xelatex");
  assert.equal(options.papersize, "a4");
  assert.equal(options.pageNumbers, true);
});

test("CLI options override JSON config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdtopdf-test-"));
  const configPath = path.join(dir, "config.json");

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      preset: "plain",
      fontsize: "10pt",
      margin: "3cm"
    })
  );

  const options = resolveOptions({
    config: configPath,
    fontsize: "12pt"
  });

  assert.equal(options.preset, "plain");
  assert.equal(options.fontsize, "12pt");
  assert.equal(options.margin, "3cm");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("loadConfig resolves path values relative to the config file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdtopdf-test-"));
  const configPath = path.join(dir, "config.json");

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      logo: "assets/logo.png",
      include: ["latex/header.tex"],
      metadata: "metadata.yaml",
      fontDir: "fonts",
      fontRegular: "NotoSerif-Regular.ttf"
    })
  );

  const config = loadConfig(configPath);

  assert.equal(config.logo, path.join(dir, "assets/logo.png"));
  assert.deepEqual(config.include, [path.join(dir, "latex/header.tex")]);
  assert.deepEqual(config.metadata, [path.join(dir, "metadata.yaml")]);
  assert.equal(config.fontDir, path.join(dir, "fonts"));
  assert.equal(config.fontRegular, "NotoSerif-Regular.ttf");

  fs.rmSync(dir, { recursive: true, force: true });
});

test("buildPandocArgs infers output path for one input file", () => {
  const { args, outputPath } = buildPandocArgs(resolveOptions(), ["docs/example.md"]);

  assert.equal(outputPath, "docs/example.pdf");
  assert.deepEqual(args.slice(-3), ["-o", "docs/example.pdf", "docs/example.md"]);
});

test("buildPandocArgs rejects ambiguous output without dry-run", () => {
  assert.throws(
    () => buildPandocArgs(resolveOptions(), ["a.md", "b.md"]),
    /Output path is required/
  );
});

test("buildPandocArgs creates configurable logo header", () => {
  const { args, tempFiles } = buildPandocArgs(
    resolveOptions({
      out: "out.pdf",
      logo: "brand/logo.png",
      logoAllPages: true,
      logoHeight: "1.3cm",
      headheight: "48pt",
      headsep: "24pt"
    }),
    ["input.md"]
  );

  const includeArg = args.find((arg) => arg.startsWith("--include-in-header="));
  assert.ok(includeArg);

  const headerPath = includeArg.replace("--include-in-header=", "");
  const header = fs.readFileSync(headerPath, "utf8");
  assert.match(header, /documentheader/);
  assert.match(header, /logo\.png/);
  assert.match(header, /height=1\.3cm/);
  assert.match(args.join(" "), /geometry=margin=2\.5cm,headheight=48pt,headsep=24pt/);

  cleanupTempFiles(tempFiles);
});

test("buildPandocArgs supports font files without requiring installed fonts", () => {
  const { args, tempFiles } = buildPandocArgs(
    resolveOptions({
      out: "out.pdf",
      fontFamily: "ExampleFont",
      fontDir: "fonts",
      fontRegular: "Example-Regular.ttf",
      fontBold: "Example-Bold.ttf"
    }),
    ["input.md"]
  );

  const includeArg = args.find((arg) => arg.startsWith("--include-in-header="));
  assert.ok(includeArg);

  const headerPath = includeArg.replace("--include-in-header=", "");
  const header = fs.readFileSync(headerPath, "utf8");
  assert.match(header, /\\setmainfont/);
  assert.match(header, /Path=.*fonts\//);
  assert.match(header, /UprightFont=\{Example-Regular\.ttf\}/);
  assert.match(header, /BoldFont=\{Example-Bold\.ttf\}/);

  assert.equal(args.join(" ").includes("mainfont=ExampleFont"), false);

  cleanupTempFiles(tempFiles);
});

test("buildPandocArgs treats any font file field as a file font configuration", () => {
  const { args, tempFiles } = buildPandocArgs(
    resolveOptions({
      out: "out.pdf",
      fontFamily: "ExampleFont",
      fontBoldItalic: "Example-BoldItalic.ttf"
    }),
    ["input.md"]
  );

  const includeArg = args.find((arg) => arg.startsWith("--include-in-header="));
  assert.ok(includeArg);

  const headerPath = includeArg.replace("--include-in-header=", "");
  const header = fs.readFileSync(headerPath, "utf8");
  assert.match(header, /BoldItalicFont=\{Example-BoldItalic\.ttf\}/);
  assert.equal(args.join(" ").includes("mainfont=ExampleFont"), false);

  cleanupTempFiles(tempFiles);
});

test(
  "runPandoc returns a failure status when pandoc is killed by a signal",
  { skip: process.platform === "win32" },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdtopdf-test-"));
    const fakePandoc = path.join(dir, "pandoc");
    fs.writeFileSync(
      fakePandoc,
      '#!/usr/bin/env node\nprocess.kill(process.pid, "SIGTERM");\n'
    );
    fs.chmodSync(fakePandoc, 0o755);

    const originalPath = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${originalPath}`;
    try {
      assert.notEqual(runPandoc(["input.md"]), 0);
    } finally {
      process.env.PATH = originalPath;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

test("buildPandocArgs does not mutate the caller's include array", () => {
  const include = ["a.tex"];
  const { args, tempFiles } = buildPandocArgs(
    resolveOptions({ out: "out.pdf", logo: "brand/logo.png", include }),
    ["input.md"]
  );

  assert.deepEqual(include, ["a.tex"]);
  assert.ok(args.includes("--include-in-header=a.tex"));
  assert.equal(
    args.filter((arg) => arg.startsWith("--include-in-header=")).length,
    2
  );

  cleanupTempFiles(tempFiles);
});

test("loadConfig rejects values with the wrong type and unknown keys", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdtopdf-test-"));
  const configPath = path.join(dir, "config.json");
  const cases = [
    [{ pageNumbers: "false" }, /pageNumbers/],
    [{ margin: 123 }, /margin/],
    [{ out: 123 }, /out/],
    [{ include: [123] }, /include/],
    [{ metadata: 123 }, /metadata/],
    [{ cjkFonts: "PingFang SC" }, /cjkFonts/],
    [{ margn: "2cm" }, /margn/]
  ];

  for (const [config, pattern] of cases) {
    fs.writeFileSync(configPath, JSON.stringify(config));
    assert.throws(() => loadConfig(configPath), pattern, JSON.stringify(config));
  }

  fs.writeFileSync(
    configPath,
    JSON.stringify({ pageNumbers: false, margin: "2cm", include: "a.tex" })
  );
  assert.equal(loadConfig(configPath).pageNumbers, false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("buildPandocArgs does not pass a leading-dash input to pandoc as an option", () => {
  const { args } = buildPandocArgs(resolveOptions({ out: "out.pdf" }), [
    "--output=/tmp/x.pdf"
  ]);
  assert.equal(args.at(-1), "./--output=/tmp/x.pdf");

  const stdin = buildPandocArgs(resolveOptions({ out: "out.pdf", dryRun: true }), ["-"]);
  assert.equal(stdin.args.at(-1), "-");
});

test("CLI --metadata and --include do not swallow the input file", () => {
  const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      cliPath,
      "--dry-run",
      "--metadata",
      "meta.yaml",
      "--metadata",
      "extra.yaml",
      "--include",
      "a.tex",
      "input.md"
    ],
    { encoding: "utf8" }
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--metadata-file=meta\.yaml/);
  assert.match(result.stdout, /--metadata-file=extra\.yaml/);
  assert.match(result.stdout, /--include-in-header=a\.tex/);
  assert.equal(result.stdout.includes("--metadata-file=input.md"), false);
  assert.match(result.stdout.trim(), /-o input\.pdf input\.md$/);
});

test("CLI keeps config metadata when --metadata is not passed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdtopdf-test-"));
  const configPath = path.join(dir, "config.json");
  fs.writeFileSync(configPath, JSON.stringify({ metadata: "meta.yaml" }));

  const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [cliPath, "--dry-run", "--config", configPath, "input.md"],
    { encoding: "utf8" }
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--metadata-file=.*meta\.yaml/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("cleanupTempFiles only removes mdtopdf temp directories", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-"));
  const file = path.join(dir, "real.tex");
  fs.writeFileSync(file, "keep me");

  cleanupTempFiles([file]);

  assert.equal(fs.readFileSync(file, "utf8"), "keep me");
  fs.rmSync(dir, { recursive: true, force: true });
});
