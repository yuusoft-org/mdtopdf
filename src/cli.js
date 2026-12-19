#!/usr/bin/env node
import { Command } from "commander";
import {
  buildPandocArgs,
  checkRuntime,
  cleanupTempFiles,
  convertMarkdownToPdf,
  formatCommand,
  resolveOptions
} from "./index.js";
import { PRESETS } from "./presets.js";

const program = new Command();

program
  .name("mdtopdf")
  .description("Convert Markdown to PDF using pandoc")
  .argument("[files...]", "Markdown files. Reads stdin when omitted.")
  .option("-o, --out <file>", "Output PDF file. Defaults to input basename for one input file.")
  .option("--config <file>", "JSON config file. CLI flags override config values.")
  .option("--preset <name>", `Preset name (${Object.keys(PRESETS).join(", ")})`)
  .option("--pdf-engine <name>", "Pandoc PDF engine (xelatex, lualatex, wkhtmltopdf, etc.)")
  .option("--papersize <size>", "Paper size (a4, letter, etc.)")
  .option("--margin <value>", "Page margin (e.g. 2.5cm)")
  .option("--geometry <value>", "Raw geometry string (overrides margin)")
  .option("--fontsize <size>", "Base font size (e.g. 11pt)")
  .option("--lineheight <value>", "Line spacing multiplier (e.g. 1.15)")
  .option("--font <name>", "Installed main font name")
  .option("--mono <name>", "Installed monospace font name")
  .option("--font-family <name>", "Display family name used with font files")
  .option("--font-dir <dir>", "Directory containing font files")
  .option("--font-regular <file>", "Regular font file")
  .option("--font-bold <file>", "Bold font file")
  .option("--font-italic <file>", "Italic font file")
  .option("--font-bold-italic <file>", "Bold italic font file")
  .option("--no-page-numbers", "Remove page numbers")
  .option("--page-numbers", "Show page numbers")
  .option("--logo <path>", "Logo image for header")
  .option("--logo-height <value>", "Logo height (e.g. 1.2cm)")
  .option("--logo-all-pages", "Apply logo header to all pages")
  .option("--headheight <value>", "Header height for logo (e.g. 44pt)")
  .option("--headsep <value>", "Header separation from body (e.g. 20pt)")
  .option("--no-cjk", "Disable CJK font helper definitions")
  .option("--cjk", "Enable CJK font helper definitions")
  .option("--cjk-cn <name>", "CJK Chinese font name")
  .option("--cjk-jp <name>", "CJK Japanese font name")
  .option("--cjk-kr <name>", "CJK Korean font name")
  .option("--defaults <file>", "Pandoc defaults file")
  .option("--metadata <file>", "Additional metadata file (repeatable)", collect)
  .option("--include <file>", "Additional LaTeX header include file (repeatable)", collect)
  .option("--check", "Check external dependencies and exit")
  .option("--dry-run", "Print pandoc args without running")
  .option("--verbose", "Print pandoc args")
  .showHelpAfterError();

program.parse(process.argv);

const files = program.args;
const opts = stripUndefined(program.opts());

dropIfDefault(opts, "pageNumbers");
dropIfDefault(opts, "cjk");
dropIfDefault(opts, "logoAllPages");

try {
  const resolved = resolveOptions(opts);

  if (opts.check) {
    const checks = checkRuntime(resolved);
    for (const check of checks) {
      if (check.ok) {
        console.log(`ok ${check.command}: ${check.version}`);
      } else {
        console.log(`missing ${check.command}: ${check.error}`);
      }
    }
    process.exitCode = checks.every((check) => check.ok) ? 0 : 1;
  } else if (opts.dryRun || opts.verbose) {
    const { args, tempFiles } = buildPandocArgs(resolved, files);
    console.log(formatCommand(args));
    cleanupTempFiles(tempFiles);

    if (!opts.dryRun) {
      const result = convertMarkdownToPdf(opts, files);
      process.exitCode = result.status;
    }
  } else {
    const result = convertMarkdownToPdf(opts, files);
    process.exitCode = result.status;
  }
} catch (error) {
  console.error(error.message || error);
  process.exitCode = 1;
}

function dropIfDefault(options, key) {
  const source = program.getOptionValueSource(key);
  if (source === "default") {
    delete options[key];
  }
}

function stripUndefined(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined)
  );
}

function collect(value, previous) {
  return previous ? [...previous, value] : [value];
}
