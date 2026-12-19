import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { PRESETS, DEFAULT_PRESET } from "./presets.js";

const DEFAULT_CJK_FONTS = {
  cn: "PingFang SC",
  jp: "Hiragino Sans",
  kr: "Apple SD Gothic Neo"
};

const CONFIG_PATH_KEYS = [
  "defaults",
  "logo",
  "out",
  "fontDir"
];

const CONFIG_PATH_LIST_KEYS = ["metadata", "include"];
const FONT_FILE_KEYS = ["fontRegular", "fontBold", "fontItalic", "fontBoldItalic"];

const CONFIG_STRING_KEYS = [
  "preset",
  "out",
  "pdfEngine",
  "papersize",
  "margin",
  "geometry",
  "fontsize",
  "lineheight",
  "defaults",
  "font",
  "mono",
  "fontFamily",
  "fontDir",
  ...FONT_FILE_KEYS,
  "logo",
  "logoHeight",
  "headheight",
  "headsep",
  "cjkCn",
  "cjkJp",
  "cjkKr"
];

const CONFIG_BOOLEAN_KEYS = ["pageNumbers", "logoAllPages", "cjk", "dryRun"];

export function loadConfig(configPath) {
  if (!configPath) {
    return {};
  }

  const absolutePath = path.resolve(configPath);
  const raw = fs.readFileSync(absolutePath, "utf8");
  const parsed = JSON.parse(raw);

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Config must be a JSON object: ${configPath}`);
  }

  validateConfig(parsed, configPath);

  return normalizeConfigPaths(parsed, path.dirname(absolutePath));
}

function validateConfig(config, configPath) {
  const knownKeys = new Set([
    ...CONFIG_STRING_KEYS,
    ...CONFIG_BOOLEAN_KEYS,
    ...CONFIG_PATH_LIST_KEYS,
    "cjkFonts"
  ]);

  for (const [key, value] of Object.entries(config)) {
    if (!knownKeys.has(key)) {
      throw new Error(`Unknown config key "${key}": ${configPath}`);
    }

    if (CONFIG_STRING_KEYS.includes(key) && typeof value !== "string") {
      throw new Error(`Config "${key}" must be a string: ${configPath}`);
    }

    if (CONFIG_BOOLEAN_KEYS.includes(key) && typeof value !== "boolean") {
      throw new Error(`Config "${key}" must be a boolean: ${configPath}`);
    }

    if (
      CONFIG_PATH_LIST_KEYS.includes(key) &&
      typeof value !== "string" &&
      !(Array.isArray(value) && value.every((item) => typeof item === "string"))
    ) {
      throw new Error(
        `Config "${key}" must be a string or an array of strings: ${configPath}`
      );
    }

    if (
      key === "cjkFonts" &&
      (typeof value !== "object" ||
        value === null ||
        Array.isArray(value) ||
        !Object.values(value).every((item) => typeof item === "string"))
    ) {
      throw new Error(
        `Config "cjkFonts" must be an object with string values: ${configPath}`
      );
    }
  }
}

export function resolveOptions(cliOptions = {}) {
  const configOptions = loadConfig(cliOptions.config);
  const presetName = cliOptions.preset || configOptions.preset || DEFAULT_PRESET;
  const preset = PRESETS[presetName];

  if (!preset) {
    const names = Object.keys(PRESETS).join(", ");
    throw new Error(`Unknown preset: ${presetName}. Available: ${names}`);
  }

  const options = stripUndefined({
    ...preset,
    ...configOptions,
    ...cliOptions,
    preset: presetName
  });

  delete options.config;

  return {
    ...options,
    cjkFonts: {
      cn: options.cjkCn || options.cjkFonts?.cn || DEFAULT_CJK_FONTS.cn,
      jp: options.cjkJp || options.cjkFonts?.jp || DEFAULT_CJK_FONTS.jp,
      kr: options.cjkKr || options.cjkFonts?.kr || DEFAULT_CJK_FONTS.kr
    }
  };
}

export function buildPandocArgs(options, inputs = []) {
  const args = [];
  const tempFiles = [];
  const outputPath = resolveOutputPath(options, inputs);

  if (!outputPath && !options.dryRun) {
    throw new Error(
      "Output path is required when reading from stdin or combining multiple inputs. Use -o, --out."
    );
  }

  if (options.defaults) {
    args.push(`--defaults=${options.defaults}`);
  }

  const metadataFiles = asArray(options.metadata);
  for (const file of metadataFiles) {
    args.push(`--metadata-file=${file}`);
  }

  const includeFiles = [...asArray(options.include)];

  const headerContent = buildHeaderInclude(options);
  if (headerContent.trim().length > 0) {
    const headerFile = writeTempFile("header.tex", headerContent);
    includeFiles.push(headerFile);
    tempFiles.push(headerFile);
  }

  for (const file of includeFiles) {
    args.push(`--include-in-header=${file}`);
  }

  if (options.pdfEngine) {
    args.push(`--pdf-engine=${options.pdfEngine}`);
  }

  const geometry = buildGeometry(options);
  if (geometry) {
    args.push("-V", `geometry=${geometry}`);
  }

  addVar(args, "papersize", options.papersize);
  addVar(args, "fontsize", options.fontsize);
  addVar(args, "linestretch", options.lineheight);

  if (!hasFileFont(options)) {
    addVar(args, "mainfont", options.font);
  }

  addVar(args, "monofont", options.mono);

  if (options.pageNumbers === false) {
    args.push("-V", "pagestyle=empty");
  }

  if (outputPath) {
    args.push("-o", outputPath);
  }

  if (!inputs || inputs.length === 0) {
    args.push("-");
  } else {
    // A bare leading-dash name would reach pandoc as an option, not a file.
    args.push(
      ...inputs.map((input) =>
        input.startsWith("-") && input !== "-" ? `./${input}` : input
      )
    );
  }

  return { args, tempFiles, outputPath };
}

export function runPandoc(args) {
  const result = spawnSync("pandoc", args, { stdio: "inherit" });
  if (result.error) {
    if (result.error.code === "ENOENT") {
      throw new Error("pandoc not found on PATH. Install pandoc and try again.");
    }
    throw result.error;
  }
  // status is null when pandoc was killed by a signal.
  return result.status ?? 1;
}

export function convertMarkdownToPdf(options, inputs) {
  const resolved = resolveOptions(options);
  const { args, tempFiles, outputPath } = buildPandocArgs(resolved, inputs);

  try {
    if (outputPath && !resolved.dryRun) {
      ensureOutputDirectory(outputPath);
    }

    const status = resolved.dryRun ? 0 : runPandoc(args);
    return { args, tempFiles, outputPath, status };
  } finally {
    cleanupTempFiles(tempFiles);
  }
}

export function checkRuntime(options = {}) {
  const resolved = resolveOptions(options);
  const checks = [checkCommand("pandoc")];

  if (resolved.pdfEngine) {
    checks.push(checkCommand(getCommandName(resolved.pdfEngine)));
  }

  return checks;
}

export function formatCommand(args) {
  return ["pandoc", ...args].map(shellQuote).join(" ");
}

function buildGeometry(options) {
  if (options.geometry) {
    return options.geometry;
  }

  if (!options.margin) {
    return "";
  }

  const parts = [`margin=${options.margin}`];

  if (options.logo) {
    const headheight = options.headheight || "36pt";
    const headsep = options.headsep || "12pt";
    parts.push(`headheight=${headheight}`);
    parts.push(`headsep=${headsep}`);
  }

  return parts.join(",");
}

function buildHeaderInclude(options) {
  const lines = [];

  if (hasFileFont(options)) {
    lines.push(...buildFontInclude(options));
  }

  if (options.cjk) {
    lines.push(`\\newfontfamily\\cjkCN{${options.cjkFonts.cn}}`);
    lines.push(`\\newfontfamily\\cjkJP{${options.cjkFonts.jp}}`);
    lines.push(`\\newfontfamily\\cjkKR{${options.cjkFonts.kr}}`);
  }

  if (options.logo) {
    const logoPath = normalizePath(options.logo);
    const logoHeight = options.logoHeight || "1.2cm";
    const headheight = options.headheight || "36pt";

    lines.push("\\usepackage{graphicx}");
    lines.push("\\usepackage{fancyhdr}");
    lines.push(`\\setlength{\\headheight}{${headheight}}`);
    lines.push("\\fancypagestyle{documentheader}{");
    lines.push("  \\fancyhf{}");
    lines.push(
      `  \\fancyhead[L]{\\includegraphics[height=${logoHeight}]{\\detokenize{${logoPath}}}}`
    );
    lines.push("  \\renewcommand{\\headrulewidth}{0pt}");
    lines.push("}");

    if (options.logoAllPages) {
      lines.push("\\pagestyle{documentheader}");
    } else {
      lines.push("\\AtBeginDocument{\\thispagestyle{documentheader}}");
    }
  }

  return lines.join("\n") + "\n";
}

function buildFontInclude(options) {
  const lines = [];
  const entries = [];

  if (options.fontDir) {
    entries.push(`Path={${normalizeDirPath(options.fontDir)}}`);
  }

  addFontEntry(entries, "UprightFont", options.fontRegular);
  addFontEntry(entries, "BoldFont", options.fontBold);
  addFontEntry(entries, "ItalicFont", options.fontItalic);
  addFontEntry(entries, "BoldItalicFont", options.fontBoldItalic);

  const familyName = options.fontFamily || options.font || "DocumentFont";

  lines.push("\\setmainfont[");
  lines.push(entries.map((entry) => `  ${entry}`).join(",\n"));
  lines.push(`]{${familyName}}`);

  return lines;
}

function addFontEntry(entries, key, value) {
  if (!value) {
    return;
  }

  entries.push(`${key}={${normalizeFontValue(value)}}`);
}

function writeTempFile(filename, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mdtopdf-"));
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

export function cleanupTempFiles(files) {
  for (const file of files) {
    // Only ever remove temp dirs this module created (see writeTempFile).
    if (!path.basename(path.dirname(file)).startsWith("mdtopdf-")) {
      continue;
    }
    try {
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

function resolveOutputPath(options, inputs = []) {
  if (options.out) {
    return options.out;
  }

  if (inputs.length === 1 && inputs[0] !== "-") {
    const parsed = path.parse(inputs[0]);
    return path.join(parsed.dir, `${parsed.name}.pdf`);
  }

  return "";
}

function ensureOutputDirectory(outputPath) {
  const dir = path.dirname(path.resolve(outputPath));
  fs.mkdirSync(dir, { recursive: true });
}

function normalizeConfigPaths(config, baseDir) {
  const normalized = { ...config };

  for (const key of CONFIG_PATH_KEYS) {
    if (normalized[key]) {
      normalized[key] = resolveFromBase(normalized[key], baseDir);
    }
  }

  if (!normalized.fontDir) {
    for (const key of FONT_FILE_KEYS) {
      if (normalized[key]) {
        normalized[key] = resolveFromBase(normalized[key], baseDir);
      }
    }
  }

  for (const key of CONFIG_PATH_LIST_KEYS) {
    if (normalized[key]) {
      normalized[key] = asArray(normalized[key]).map((value) =>
        resolveFromBase(value, baseDir)
      );
    }
  }

  return normalized;
}

function resolveFromBase(value, baseDir) {
  if (typeof value !== "string" || path.isAbsolute(value)) {
    return value;
  }

  return path.join(baseDir, value);
}

function checkCommand(command) {
  const result = spawnSync(command, ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });

  return {
    command,
    ok: result.status === 0,
    version: result.stdout?.split("\n")[0] || "",
    error: result.error?.message || result.stderr?.split("\n")[0] || ""
  };
}

function getCommandName(value) {
  return String(value).split(/\s+/)[0];
}

function addVar(args, name, value) {
  if (!value) {
    return;
  }
  args.push("-V", `${name}=${value}`);
}

function asArray(value) {
  if (!value) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function hasFileFont(options) {
  return FONT_FILE_KEYS.some((key) => Boolean(options[key]));
}

function normalizePath(value) {
  return path.resolve(value).replace(/\\/g, "/");
}

function normalizeDirPath(value) {
  const normalized = normalizePath(value);
  return normalized.endsWith("/") ? normalized : `${normalized}/`;
}

function normalizeFontValue(value) {
  return String(value).replace(/\\/g, "/");
}

function stripUndefined(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined)
  );
}

function shellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_./:=@%+-]+$/.test(text)) {
    return text;
  }
  return `'${text.replace(/'/g, "'\\''")}'`;
}
