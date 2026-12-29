# LaTeX & Overleaf Manuscript Export

Root provides LaTeX (`.tex`) and Overleaf-ready package (`.zip`) exports for academic manuscripts, theses, and technical publications.

## Overview

The LaTeX export pipeline (`src/editor/export/latex.ts`) converts structured document ASTs (ProseMirror / TipTap) into clean, standard, and compilable LaTeX markup.

Exports are available in two forms:
1. **LaTeX Source (`.tex`)**: A single standalone `.tex` file containing document metadata, packages, body structure, tables, figures, captions, cross-references, and formatted citations.
2. **Overleaf Package (`.zip`)**: A bundled `.zip` archive ready for upload to [Overleaf](https://www.overleaf.com), containing:
   - `main.tex`: The master document configured with native figures, tables, cross-references, and BibTeX citations (`\cite{...}`).
   - `references.bib`: A BibTeX file generated from the cited canvas ideas and Evidence Library sources.
   - `images/`: Local image files bundled and referenced via `\includegraphics{images/figure_N.ext}`.

---

## Document Classes

Root supports the standard academic document classes via the `documentClass` configuration:

| Class | LaTeX Class | Level 1 Heading | Level 2 Heading | Level 3 Heading | Use Case |
|---|---|---|---|---|---|
| `article` (default) | `\documentclass{article}` | `\section` | `\subsection` | `\subsubsection` | Journal papers, conference articles, research reports |
| `thesis` | `\documentclass{report}` | `\chapter` | `\section` | `\subsection` | Dissertations, Master's/PhD theses, monographs |
| `report` | `\documentclass{report}` | `\chapter` | `\section` | `\subsection` | Technical reports, institutional manuals |

---

## Supported Constructs & LaTeX Mappings

### Block Elements

| TipTap Block | LaTeX Equivalent | Notes |
|---|---|---|
| `paragraph` | Text followed by blank line (`\n\n`) | Lines within paragraphs wrap naturally. |
| `heading` (1–6) | `\chapter`, `\section`, `\subsection`, `\subsubsection`, `\paragraph`, `\subparagraph` | Dynamically selected based on `documentClass`. |
| `blockquote` | `\begin{quote} ... \end{quote}` | Preserves inner blocks. |
| `codeBlock` | `\begin{verbatim} ... \end{verbatim}` | Raw verbatim text without character escaping. |
| `bulletList` | `\begin{itemize} \item ... \end{itemize}` | Nested lists render recursively. |
| `taskList` | `\begin{itemize} \item [ ] / [x] ... \end{itemize}` | Checkbox states mapped to `[ ]` or `[x]`. |
| `orderedList` | `\begin{enumerate} \item ... \end{enumerate}` | Custom start numbers use `\setcounter{enumi}{start - 1}`. |
| `table` | `\begin{table}[htbp] \begin{tabular}{...} ... \end{tabular} \end{table}` | Headers in bold, horizontal dividers with `\hline`. |
| `figure` | `\begin{figure}[htbp] \centering \includegraphics ... \caption{...} \label{...} \end{figure}` | Automatic figure numbering and cross-referencing. |
| `horizontalRule` | `\hrulefill` | Standard rule divider. |

### Inline Marks

| Mark | LaTeX Equivalent |
|---|---|
| Bold | `\textbf{...}` |
| Italic | `\textit{...}` |
| Strikethrough | `\sout{...}` (via `ulem` package) |
| Highlight | `\hl{...}` (via `soul` package) |
| Inline code | `\texttt{...}` |
| Link (`href`) | `\href{url}{...}` (via `hyperref` package) |
| Hard break | `\\` |

### Special Characters

The 10 reserved TeX special characters are safely escaped in all textual content:
`\`, `{`, `}`, `$`, `&`, `#`, `%`, `_`, `^`, `~`.

---

## Captions, Numbering, and Cross-References

- Figures and captioned tables automatically register stable labels: `\label{fig:<id>}` and `\label{tab:<id>}`.
- Cross-references (`crossRef` nodes) map to native LaTeX `Figure~\ref{fig:<id>}` and `Table~\ref{tab:<id>}`. LaTeX resolves the numbers dynamically in document order upon compilation.
- When captioned elements are present, `\listoffigures` and `\listoftables` are generated in the document front matter unless disabled via `generateLists: false`.

---

## Citations and BibTeX Integration

1. **BibTeX Mode (Overleaf Package & `bibliographyFile`)**:
   - Citations referencing ideas with sources or Evidence Library records produce `~\cite{bibKey}` (or `~\cite[p.~X]{bibKey}` when page provenance exists).
   - Corresponding entries are exported to `references.bib` using standard `@article`, `@book`, etc. types.
   - The document postamble includes `\bibliographystyle{plain}` and `\bibliography{references}`.
2. **Footnote Mode**:
   - When no bibliography file is specified, or for ideas without scholarly sources, citations fall back gracefully to `\footnote{...}` containing the full citation text formatted according to the active citation style (APA, Harvard, Vancouver, Chicago, etc.).

---

## Unsupported Constructs & Fallback Policy

Root follows a strict **content-preservation fallback policy**: no text or structural information is silently discarded when encountering unsupported or custom TipTap nodes:

1. **Custom / Unknown Block Nodes**:
   - If an unrecognized container or extension block is encountered (e.g. callout boxes, accordion sections, custom embeds), Root extracts and recursively processes the block's `content` children as standard blocks. The unknown outer wrapper is omitted while preserving all enclosed text and media.
2. **Unrecognized Inline Nodes**:
   - If an inline node is unrecognized, Root inspects its `text` property or recursively renders its `content` children.
3. **External Media & Embeds**:
   - Audio, video, and third-party widgets fall back to their hyperlinked caption or raw URL in an `\href` link.
4. **Tracked Changes**:
   - Only accepted edits leave the application. Pending or rejected diff annotations are resolved via `resolveTrackedChanges(rawContent, 'accepted')` prior to conversion.
