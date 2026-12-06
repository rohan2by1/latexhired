// Real-time LaTeX (and JSON) syntax error checking for the editor.
// Runs on the live document via @codemirror/lint so syntax errors show immediately as you type.

export interface SyntaxFix {
  from: number;
  to: number;
  insert: string;
}

export interface SyntaxIssue {
  from: number;
  to: number;
  severity: "error" | "warning";
  source: string;
  message: string;
  fixLabel?: string;
  fix?: SyntaxFix[];
}

const VERBATIM_ENVS = new Set(["verbatim", "verbatim*", "lstlisting", "minted", "comment", "filecontents", "filecontents*"]);

/**
 * Mask comments, `\verb...`, and verbatim environments with spaces while preserving
 * exact character offsets and newlines.
 */
function maskNonCode(text: string): string {
  const chars = text.split("");
  const blankRange = (start: number, end: number) => {
    for (let i = start; i < end && i < chars.length; i++) {
      if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
    }
  };

  // Mask verbatim environments
  const verbEnvRe = /\\begin\{(verbatim\*?|lstlisting|minted|comment|filecontents\*?)\}([\s\S]*?)\\end\{\1\}/g;
  for (const m of text.matchAll(verbEnvRe)) {
    const start = m.index! + m[0].indexOf("}") + 1;
    const end = m.index! + m[0].lastIndexOf("\\end");
    blankRange(start, end);
  }

  // Mask \verb<delim>...<delim>
  for (const m of text.matchAll(/\\verb\*?([^\w\s*])[^\n]*?\1/g)) {
    blankRange(m.index!, m.index! + m[0].length);
  }

  // Mask % comments (not preceded by an unescaped \)
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === "\\") {
      i += 2;
      continue;
    }
    if (chars[i] === "%") {
      const start = i;
      while (i < chars.length && chars[i] !== "\n") i++;
      blankRange(start, i);
      continue;
    }
    i++;
  }

  return chars.join("");
}

export function checkTexSyntax(raw: string): SyntaxIssue[] {
  const text = maskNonCode(raw);
  const issues: SyntaxIssue[] = [];

  // 1. Braces { and }
  const braceStack: number[] = [];
  // 2. Math delimiters
  let inlineMathStart: number | null = null;
  let bracketMathStart: number | null = null;
  let parenMathStart: number | null = null;

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    if (ch === "\\") {
      const next = text[i + 1];
      // Escaped single char like \{ \} \$ \\ \%
      if (next === "{" || next === "}" || next === "$" || next === "\\") {
        i += 2;
        continue;
      }
      if (next === "[") {
        if (bracketMathStart !== null) {
          issues.push({
            from: i,
            to: i + 2,
            severity: "error",
            source: "LaTeX Syntax",
            message: "Nested '\\[' inside an already-open display math block.",
          });
        } else {
          bracketMathStart = i;
        }
        i += 2;
        continue;
      }
      if (next === "]") {
        if (bracketMathStart === null) {
          issues.push({
            from: i,
            to: i + 2,
            severity: "error",
            source: "LaTeX Syntax",
            message: "Unexpected '\\]' with no matching '\\['.",
          });
        } else {
          bracketMathStart = null;
        }
        i += 2;
        continue;
      }
      if (next === "(") {
        if (parenMathStart !== null) {
          issues.push({
            from: i,
            to: i + 2,
            severity: "error",
            source: "LaTeX Syntax",
            message: "Nested '\\(' inside an already-open inline math block.",
          });
        } else {
          parenMathStart = i;
        }
        i += 2;
        continue;
      }
      if (next === ")") {
        if (parenMathStart === null) {
          issues.push({
            from: i,
            to: i + 2,
            severity: "error",
            source: "LaTeX Syntax",
            message: "Unexpected '\\)' with no matching '\\('.",
          });
        } else {
          parenMathStart = null;
        }
        i += 2;
        continue;
      }
      i += 2;
      continue;
    }

    if (ch === "{") {
      braceStack.push(i);
    } else if (ch === "}") {
      if (braceStack.length === 0) {
        issues.push({
          from: i,
          to: i + 1,
          severity: "error",
          source: "LaTeX Syntax",
          message: "Unexpected closing brace '}' with no matching '{'.",
        });
      } else {
        braceStack.pop();
      }
    } else if (ch === "$") {
      if (text[i + 1] === "$") {
        // $$ display math pair
        i += 2;
        continue;
      }
      if (inlineMathStart === null) {
        inlineMathStart = i;
      } else {
        inlineMathStart = null;
      }
    } else if (ch === "\n" && text[i + 1] === "\n" && inlineMathStart !== null) {
      // Blank line inside inline $...$ is a TeX paragraph-break error
      issues.push({
        from: inlineMathStart,
        to: inlineMathStart + 1,
        severity: "error",
        source: "LaTeX Syntax",
        message: "Unclosed '$' before paragraph break (blank line).",
      });
      inlineMathStart = null;
    }

    i++;
  }

  for (const pos of braceStack.slice(0, 5)) {
    issues.push({
      from: pos,
      to: pos + 1,
      severity: "error",
      source: "LaTeX Syntax",
      message: "Unclosed '{' — missing matching '}'.",
    });
  }

  if (inlineMathStart !== null) {
    issues.push({
      from: inlineMathStart,
      to: inlineMathStart + 1,
      severity: "error",
      source: "LaTeX Syntax",
      message: "Unclosed '$' inline math delimiter.",
    });
  }
  if (bracketMathStart !== null) {
    issues.push({
      from: bracketMathStart,
      to: bracketMathStart + 2,
      severity: "error",
      source: "LaTeX Syntax",
      message: "Unclosed '\\[' display math delimiter — missing '\\]'.",
    });
  }
  if (parenMathStart !== null) {
    issues.push({
      from: parenMathStart,
      to: parenMathStart + 2,
      severity: "error",
      source: "LaTeX Syntax",
      message: "Unclosed '\\(' inline math delimiter — missing '\\)'.",
    });
  }

  // 3. \begin{env} / \end{env} matching
  const envStack: Array<{ name: string; from: number; to: number }> = [];
  for (const m of text.matchAll(/\\(begin|end)\{([^}\n]+)\}/g)) {
    const kind = m[1];
    const name = m[2].trim();
    const from = m.index!;
    const to = from + m[0].length;
    if (VERBATIM_ENVS.has(name) && kind === "begin") {
      envStack.push({ name, from, to });
      continue;
    }
    if (kind === "begin") {
      envStack.push({ name, from, to });
    } else {
      if (envStack.length === 0) {
        issues.push({
          from,
          to,
          severity: "error",
          source: "LaTeX Syntax",
          message: `Unexpected \\end{${name}} with no matching \\begin{${name}}.`,
        });
      } else if (envStack[envStack.length - 1].name === name) {
        envStack.pop();
      } else {
        // Check if `name` is deeper in the stack (meaning inner environments were left unclosed)
        let matchIdx = -1;
        for (let k = envStack.length - 1; k >= 0; k--) {
          if (envStack[k].name === name) {
            matchIdx = k;
            break;
          }
        }
        if (matchIdx >= 0) {
          while (envStack.length - 1 > matchIdx) {
            const unclosed = envStack.pop()!;
            issues.push({
              from: unclosed.from,
              to: unclosed.to,
              severity: "error",
              source: "LaTeX Syntax",
              message: `Unclosed \\begin{${unclosed.name}} before \\end{${name}}.`,
            });
          }
          envStack.pop();
        } else {
          const expected = envStack.pop()!;
          const nameFrom = from + "\\end{".length;
          const nameTo = nameFrom + m[2].length;
          issues.push({
            from,
            to,
            severity: "error",
            source: "LaTeX Syntax",
            message: `Mismatched environment: expected \\end{${expected.name}}, found \\end{${name}}.`,
            fixLabel: `Change to \\end{${expected.name}}`,
            fix: [{ from: nameFrom, to: nameTo, insert: expected.name }],
          });
        }
      }
    }
  }

  for (const unclosed of envStack) {
    issues.push({
      from: unclosed.from,
      to: unclosed.to,
      severity: "error",
      source: "LaTeX Syntax",
      message: `Unclosed \\begin{${unclosed.name}} — missing \\end{${unclosed.name}}.`,
      fixLabel: `Insert \\end{${unclosed.name}} at end`,
      fix: [{ from: raw.length, to: raw.length, insert: `\n\\end{${unclosed.name}}\n` }],
    });
  }

  // 4. Duplicate \label{...}
  const labels = new Map<string, number>();
  for (const m of text.matchAll(/\\label\{([^}\n]+)\}/g)) {
    const label = m[1].trim();
    if (!label) continue;
    if (labels.has(label)) {
      issues.push({
        from: m.index!,
        to: m.index! + m[0].length,
        severity: "warning",
        source: "LaTeX Lint",
        message: `Duplicate \\label{${label}} (already defined earlier).`,
      });
    } else {
      labels.set(label, m.index!);
    }
  }

  return issues;
}

export function checkJsonSyntax(raw: string): SyntaxIssue[] {
  if (!raw.trim()) return [];
  try {
    JSON.parse(raw);
    return [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return [{
      from: 0,
      to: Math.min(raw.length, 1),
      severity: "error",
      source: "JSON Syntax",
      message: msg,
    }];
  }
}
