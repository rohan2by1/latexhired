# LatexHired

**LatexHired** is a local-first desktop LaTeX editor built with **Electron**, **TypeScript**, **Vite**, and **CodeMirror 6**. Everything runs and compiles locally on your machine with **Tectonic** or **TeX Live**—no account required and nothing is uploaded.

## Features

- **LaTeX Editor (CodeMirror 6)**
  - Syntax highlighting, autocompletion for LaTeX commands, environments, packages, `\ref` labels, and customizable snippets.
  - Inline math preview, equation editor (`MathLive`), table editor, and writing checks with quick fixes.
  - Optional Vim keybindings, relative line numbers, focus mode, split editor panes, and custom dark/light themes.
- **Compile & Preview**
  - Toolbar compile-target selector to choose which `.tex` file in your project to compile.
  - Compiles in the background (with Tectonic, `latexmk`, or `pdflatex`) to a temporary preview directory without cluttering your project folder with `.pdf` or build files.
  - Built-in PDF preview powered by `pdf.js` with zoom, text search, dark-PDF mode, and a **Download** button that prompts for save location and filename (defaulting to the compiled file's name).
  - One-click **Install LaTeX** setup on the welcome screen to download and configure Tectonic automatically.
- **Project Workspace**
  - Real-time file tree that automatically reflects files and folders added, renamed, or deleted on disk.
  - VS Code-style inline renaming directly inside the file tree.
  - Project-wide search, file outline, and command palette.
- **Sheet**
  - Full-workspace spreadsheet view spanning the main and right panels.
  - Resizable columns, formula bar (`=SUM`, `=AVERAGE`, `=MIN`, `=MAX`, `=COUNT`, and arithmetic), per-cell or per-column dropdown menus, CSV export, and an in-app confirmation modal before clearing.

## Tech Stack

- **Desktop Shell**: Electron (`electron/main.cjs`, `electron/preload.cjs`)
- **Frontend**: TypeScript, Vite, CodeMirror 6, `pdfjs-dist`, KaTeX, MathLive
- **Packaging**: `electron-builder` (Windows NSIS installer)

## Development & Build

```bash
# Install dependencies
npm install

# Run in development mode (Vite + Electron)
npm run electron:dev

# Type-check and build the frontend bundle
npm run build

# Build and launch Electron from the production bundle
npm run electron:start

# Package Windows installer (.exe) into release/
npm run dist:win
```

## License

MIT — see [LICENSE](LICENSE).
