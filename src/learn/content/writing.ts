import type { Track } from '../types';

export const writingTrack: Track = {
  id: 'writing',
  title: 'Writing up',
  kicker: 'Writing',
  summary: 'Open a document beside the canvas, cite ideas and sources, generate chapters, apply institutional formatting and export.',
  outcome: 'You can draft a connected document from your map and export it in the format your course or journal needs.',
  color: 'finding',
  lessons: [
    {
      slug: 'documents-and-templates',
      title: 'Documents, templates and drafting from the canvas',
      summary: 'Start from a structured template or from a branch of your map, switch to Split view, and keep the writing linked to the ideas it came from.',
      minutes: 7,
      objectives: [
        'Create a blank or structured document and find your way around the document pane',
        'Draft a document from a selected idea, a multi-card selection or a template',
        'Use Split view to write beside the canvas and understand the save indicator',
      ],
      sections: [
        {
          id: 'opening-writing',
          title: 'Where writing lives',
          blocks: [
            {
              type: 'p',
              text: 'Writing is part of the same workspace as the canvas. Open the **Writing** view from the rail (or press `Alt+2` for Split, `Alt+3` for Write). Each project can hold several documents, listed under Writing in the rail and on the document start page.',
            },
            {
              type: 'p',
              text: 'With no document open you see **Write up your research**: drafting shortcuts when something is selected on the canvas, a set of templates, and a **Continue writing** list of the project’s existing documents with word counts and last-edited dates.',
            },
            {
              type: 'media',
              id: 'writing-start-page',
              caption: 'The document start page: draft from the canvas when an idea is selected, templates for structured documents, and recent documents to continue.',
              alt: 'Document start page offering to draft from a selected canvas idea, template cards such as dissertation and empirical paper, and a list of existing documents.',
              mock: { kind: 'split', title: 'Write up your research', labels: ['Draft from the canvas', 'Academic dissertation / thesis', 'Empirical journal article', 'Research brief', 'Continue writing'] },
            },
          ],
        },
        {
          id: 'templates',
          title: 'Pick a starting point',
          blocks: [
            {
              type: 'p',
              text: 'Templates create a document with useful headings and, for the academic ones, a structure that maps to your research stages.',
            },
            {
              type: 'features',
              items: [
                { name: 'Blank document', tag: 'Simple', text: 'An empty page for notes, memos or a format of your own.' },
                { name: 'Academic dissertation / thesis', tag: 'Structured', text: 'Preliminary pages including abstract and acknowledgements, then Chapters 1–5 anchored to your research stages. Individual sections can be marked required.' },
                { name: 'Empirical journal article', tag: 'Structured', text: 'Abstract, Introduction, Related Work & Hypotheses, Methodology, Results & Discussion, Conclusion & Limitations.' },
                { name: 'Research brief', tag: 'Short', text: 'Question, key findings, evidence, open questions and conclusion.' },
                { name: 'Literature review', tag: 'Themes', text: 'Scope, themes, what the sources agree and disagree on, gaps and where your work fits.' },
                { name: 'Meeting or interview notes', tag: 'Notes', text: 'Who, what was said, and follow-ups.' },
              ],
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Start simple, structure later',
              body: 'You do not have to choose a dissertation on day one. A Research brief or blank document is easier to finish, and you can generate chapters or add headings as the project grows.',
            },
          ],
        },
        {
          id: 'draft-from-canvas',
          title: 'Draft from the canvas',
          blocks: [
            {
              type: 'p',
              text: 'When you select a card on the canvas, the start page offers **Draft from the canvas**: Root outlines a document from that idea and the ideas below it, so the draft follows your map rather than starting from nothing.',
            },
            {
              type: 'p',
              text: 'When several cards are selected (Ctrl/⌘-click or drag a box), the option becomes **Draft from N selected objects**: one section per card, grouped by type, linked to the canvas so later edits on the canvas flag the sections that may need updating. With AI enabled, **Draft with AI** is also offered (Pro) to write a first draft across the selected objects, citing each one.',
            },
            {
              type: 'media',
              id: 'writing-split-view',
              caption: 'Split view: the canvas on the left and the document on the right. Selecting a card on the left highlights what it contributes to the draft.',
              alt: 'Split-screen workspace with a canvas of connected cards on the left and a document editor with cited ideas on the right.',
              mock: { kind: 'split', title: 'Split view', labels: ['Topic · School start times', 'Finding · +34 min sleep', 'Introduction …', 'A later start may add [@Riverside 2023]'] },
            },
            {
              type: 'p',
              text: 'At the top of an open document you see the document title (editable), word count, save status, export button, chapter generator, formatting button and outline toggle. Use the back arrow to return to the document list without leaving the project.',
            },
          ],
        },
        {
          id: 'try-document',
          title: 'Try it: draft your first section',
          blocks: [
            {
              type: 'try',
              title: 'Turn a branch into a draft',
              body: 'Select a card that has at least one child on your canvas, switch to Split view, and choose Draft from the canvas. Read the outline and loosen the first paragraph so it sounds like you.',
              action: { label: 'Open your workspace', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'Start writing from a template or a branch of the map. The document stays inside the project, so citations and updates still connect back to the canvas.',
    },
    {
      slug: 'editor-and-citations',
      title: 'The editor, @ citations and Make idea',
      summary: 'Format prose, cite ideas and sources with @, drag cards into a document, and pull useful sentences back onto the canvas as new ideas.',
      minutes: 8,
      objectives: [
        'Use the formatting toolbar, the slash menu and the selection bubble menu',
        'Cite canvas ideas and library sources so citations stay connected to the map',
        'Turn document text into an idea on the canvas and see where each idea is cited',
      ],
      sections: [
        {
          id: 'formatting',
          title: 'A focused editor',
          blocks: [
            {
              type: 'p',
              text: 'The document editor has a single formatting toolbar with undo and redo, text style (Text, Heading 1–3), bold, italic, underline, strikethrough, highlight, inline code, link, bulleted, numbered and checklist lists, quote, table and image. The outline toggle shows the chapters, headings and word counts beside the document for jumping around a long draft.',
            },
            {
              type: 'p',
              text: 'Type `/` on an empty line to open the block menu and insert headings, lists, tables, quotes or an image. Type `@` anywhere to open the citation menu for the ideas on your canvas and the sources in your project library.',
            },
            {
              type: 'media',
              id: 'writing-editor-toolbar',
              caption: 'The editor with the formatting toolbar, an outline panel on the right, and the selection bubble menu offering formatting, Make idea and AI.',
              alt: 'Document editor showing a formatted research draft, an outline sidebar with chapters and word counts, and a floating selection menu.',
              mock: { kind: 'split', title: 'Draft · Literature review', labels: ['Heading 2 · Findings', 'Students slept longer after the later start [@Riverside]', 'Make idea', 'AI'], },
            },
            {
              type: 'p',
              text: 'An image can be inserted from the toolbar or pasted into the document. Images are uploaded to the project and stay available in exports.',
            },
          ],
        },
        {
          id: 'citing',
          title: 'Cite ideas and sources',
          blocks: [
            {
              type: 'p',
              text: 'A citation in Root is not a plain-text author-date typed by hand. When you type `@` and choose a card, the document stores a link to that idea and shows its title as a mention. Choose a library source and it stores a source reference instead.',
            },
            {
              type: 'list',
              items: [
                '**Citations follow the map.** If you rename an idea on the canvas, the document can show the current title, and the inspector’s “In documents” list flags documents written against an older version.',
                '**Drag a card in to embed it.** Dropping a card from the canvas places a card embed with its title, type and notes in the document.',
                '**Click a mention** to jump back to the card on the canvas and see what it is connected to.',
                '**Exports resolve citations.** When you export, citations become footnotes and a reference list in the style you choose; see the export lesson.',
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'A paragraph that knows where it came from',
              body: '“Students slept 34 minutes longer on school nights [@Riverside District Sleep Study].” The mention opens the library entry’s verified metadata on export, while the finding it came from stays connected to the quoted passage on the canvas.',
            },
          ],
        },
        {
          id: 'make-idea',
          title: 'Make idea: sending prose back to the canvas',
          blocks: [
            {
              type: 'p',
              text: 'Sometimes the clearest sentence is written in the document, not on the canvas. Select the text and use **+ Make idea** in the bubble menu. Root adds a new card with that text to the canvas, typed as a question if it ends with a question mark and a finding otherwise, and cites it at the selection. The new card can then be connected to the rest of the map.',
            },
            {
              type: 'p',
              text: 'The bubble menu also offers **✦ AI** when AI is enabled: **Make ideas** suggests several connected ideas from the selected text, and rewrite actions offer Improve, Shorten, Expand and Continue. AI rewrite and capture are available on the Free plan within the monthly allowance.',
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Keep the card short',
              body: 'If Make idea creates a card that is really three claims in one sentence, split it into separate cards and connect them. The document citation stays on whichever card carries the sentence.',
            },
          ],
        },
        {
          id: 'backlinks',
          title: 'See where each idea is used',
          blocks: [
            {
              type: 'p',
              text: 'Select a card and open the inspector: the **In documents** section lists every document that cites it. A stale badge marks a document written before the idea changed. Click a document to open it, or use the insert control to cite the selected card in the open document.',
            },
            {
              type: 'try',
              title: 'Cite, jump, return',
              body: 'In an open document, type @ and cite a card. Click the mention to jump to the card, then open the inspector and jump back to the document that cites it. Finish by selecting a sentence and choosing Make idea.',
            },
          ],
        },
      ],
      takeaway: 'Write normally, but cite with @ and drag cards in when they matter. Make idea sends good prose back to the map, where it can be checked and connected.',
    },
    {
      slug: 'chapters-and-formatting',
      title: 'Generate chapters and apply institutional formatting',
      summary: 'Build literature-review or thesis chapters from your graph, then upload your university guidelines and let Root extract a formatting profile you confirm.',
      minutes: 8,
      objectives: [
        'Generate a literature review chapter in one of four styles and place chapters in the document',
        'Upload institutional guidelines, review the extracted formatting rules and confirm the profile',
        'Run formatting validation and understand what unconfirmed profiles and warnings mean',
      ],
      sections: [
        {
          id: 'chapters',
          title: 'Chapters from your research graph',
          blocks: [
            {
              type: 'p',
              text: 'With a document open, click the chapters button in the document header. The **Generate chapters from project** drawer can draft a literature review chapter grounded in your canvas and library. Choose the style:',
            },
            {
              type: 'table',
              headers: ['Style', 'Best for'],
              rows: [
                ['Narrative', 'Telling the story of a field and positioning your study within it.'],
                ['Systematic', 'A transparent, question-led review with a clear search and inclusion logic.'],
                ['Scoping', 'Mapping the extent and nature of evidence on a broad question.'],
                ['Integrative', 'Bringing together theoretical and empirical work to build a new framework.'],
              ],
            },
            {
              type: 'p',
              text: 'Add optional focus or tone guidance, then generate. The draft uses the ideas and sources in your project and cites them. For a systematic review, Root shows a warning when the project does not yet contain the structured information a systematic review would need — treat the output as a starting draft, not a substitute for a proper protocol.',
            },
            {
              type: 'p',
              text: 'Generated chapters are placed into the document as new sections or updated anchored sections; you review where they go. Imported drafts are still yours to edit, and you remain responsible for every claim.',
            },
            {
              type: 'media',
              id: 'writing-chapter-generator',
              caption: 'The chapter generator drawer with the literature review style selector, optional guidance field, and the warning shown for systematic reviews.',
              alt: 'Chapter generator drawer for a literature review with narrative, systematic, scoping and integrative options.',
              mock: { kind: 'panel', title: 'Generate chapters from project', labels: ['Literature review type: Narrative', 'Focus or tone guidance', 'Chapter: Literature Review', 'Insert into document'] },
            },
          ],
        },
        {
          id: 'formatting-profile',
          title: 'Institutional formatting from a guidelines PDF',
          blocks: [
            {
              type: 'p',
              text: 'Open the formatting drawer from the document header. Upload your department’s guidelines PDF and Root extracts candidate formatting rules, each linked to the clause it came from, so you can check the source before trusting it.',
            },
            {
              type: 'p',
              text: 'The profile editor lets you review and correct the rules before confirming: page size, font, body font size, line spacing, margins, citation and referencing style, and abstract maximum words. Rules the extractor was unsure about are marked for review; nothing is applied until you choose **Confirm profile**. You can detach a profile from the document or delete it later.',
            },
            {
              type: 'media',
              id: 'writing-formatting-drawer',
              caption: 'The institutional formatting drawer: uploaded guidelines, proposed rules with quotes, editable profile fields and the validation checklist.',
              alt: 'Formatting profile drawer showing page size, font, line spacing, margins, citation style and abstract word limit fields, with a validation list.',
              mock: { kind: 'panel', title: 'Institutional format', labels: ['Guidelines.pdf uploaded', 'Page: A4 · Margins 2.5cm', 'Font: 12pt · 1.5 line spacing', 'Referencing: APA 7', 'Abstract ≤ 300 words', 'Confirm profile'] },
            },
          ],
        },
        {
          id: 'validation',
          title: 'Validation and confirmation',
          blocks: [
            {
              type: 'p',
              text: 'Once a profile is attached, the drawer runs a validation check against your document. It lists what complies and what needs attention — a missing abstract, a word count over the limit, a heading or margin rule that does not match, or a referencing style mismatch. An unconfirmed profile shows a clear notice and is not treated as authoritative until you confirm it.',
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Always check the original guidelines',
              body: 'Extraction can misread a footnote, an exception for appendices or a rule that applies only to a different degree level. The quoted anchor is there so you can compare the rule with your handbook in seconds.',
            },
            {
              type: 'p',
              text: 'The confirmed profile also feeds into PDF and Word export, so page size, margins, spacing and heading treatment carry through to the file you submit.',
            },
          ],
        },
        {
          id: 'chapters-try',
          title: 'Try it: from map to chapter',
          blocks: [
            {
              type: 'try',
              title: 'Generate a literature review draft',
              body: 'Open a document in a project with several sources and findings, open the chapter generator, choose Narrative, and place the generated chapter into the document. Then edit at least one paragraph in your own voice.',
            },
          ],
        },
      ],
      takeaway: 'Chapters give you a grounded first draft; institutional formatting turns a guidelines PDF into a confirmable profile that validation and export can use.',
    },
    {
      slug: 'sync-and-export',
      title: 'Canvas sync, conflict handling and export',
      summary: 'Review sections affected by canvas edits, accept diffs instead of silent rewrites, and export your document with the right citation style.',
      minutes: 8,
      objectives: [
        'Read the Canvas Sync banner and decide what to do with stale, diverged or missing sections',
        'Preview and accept or cancel a paragraph-level diff before regenerating a section',
        'Export a document as Word, PDF, Markdown or BibTeX with a chosen citation style',
      ],
      sections: [
        {
          id: 'canvas-sync',
          title: 'When the canvas changes after you wrote',
          blocks: [
            {
              type: 'p',
              text: 'Documents drafted from a branch, or chapters anchored to cards, remember where their sections came from. When you later edit a card on the canvas, the document does not silently rewrite your prose. Instead a **Canvas Sync** banner appears above the editor, summarising sections that need review:',
            },
            {
              type: 'features',
              items: [
                { name: 'Affected by canvas edit', tag: 'Stale', text: 'A card behind this section changed since the section was written. You can read what changed, jump to the card, regenerate with a diff preview, or mark the section as reviewed and leave your prose alone.' },
                { name: 'Edited in document', tag: 'Diverged', text: 'You edited the section in the document, so it no longer matches its source. That is often exactly right — Root just keeps track so you can decide whether to sync it back.' },
                { name: 'Missing source target', tag: 'Broken link', text: 'The card or region this section was anchored to no longer exists. You can keep the text as free prose or remove the anchor.' },
              ],
            },
            {
              type: 'media',
              id: 'writing-canvas-sync',
              caption: 'The Canvas Sync banner listing affected sections with controls to jump, acknowledge or preview a regeneration.',
              alt: 'Canvas Sync banner above a document editor listing sections affected by canvas edits with review actions.',
              mock: { kind: 'split', title: 'Canvas Sync', labels: ['1 section needs review', 'Affected by canvas edit · Findings', 'Edited in document · Discussion', 'Preview changes', 'Mark reviewed'] },
            },
            {
              type: 'p',
              text: 'Free prose outside anchored sections is never flagged or touched. Sync is deterministic — it compares your document with the canvas, not an AI opinion.',
            },
          ],
        },
        {
          id: 'diff-preview',
          title: 'Preview before a section is regenerated',
          blocks: [
            {
              type: 'p',
              text: 'Choosing to regenerate an anchored section opens a paragraph-level **diff preview**: removed paragraphs are marked, added paragraphs are marked, and unchanged text stays plain. The preview also names whether the replacement comes from the researcher action or from AI. You accept the replacement or cancel; nothing is overwritten silently.',
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Acknowledge is a real choice',
              body: 'If the card changed in a way that does not affect your paragraph — a typo fix, a new image — mark the section reviewed instead of regenerating. Acknowledging clears the alert without changing a word.',
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Conflicts between tabs or devices',
              body: 'If a document changed on the server while you were editing, Root shows a conflict notice rather than choosing for you. Load the newer version or keep your local draft; copy any paragraph you want to preserve first.',
            },
          ],
        },
        {
          id: 'exporting',
          title: 'Export a document',
          blocks: [
            {
              type: 'p',
              text: 'Click the download button in the document header. Pick a citation style first — the setting is remembered for next time — then choose a format:',
            },
            {
              type: 'table',
              headers: ['Format', 'What you get'],
              rows: [
                ['Word (.docx)', 'An editable document with images, headings, formatting and citations turned into footnotes and a reference list.'],
                ['PDF (.pdf)', 'A paginated, print-ready document with notes and any attached formatting profile applied.'],
                ['Markdown (.md)', 'Plain text with footnote references, useful for version control or another editor.'],
                ['BibTeX (.bib)', 'A bibliography file of the sources this document cites. It needs at least one cited source with metadata.'],
              ],
            },
            {
              type: 'p',
              text: 'Citation styles are **Idea notes** (footnotes explain each idea and its links, useful for drafts), **APA**, **Harvard**, **MLA**, **IEEE** and **Chicago**. Idea citations and library source citations both resolve using the metadata you verified in the library, so fixing an author or year in the entry fixes it in every export.',
            },
            {
              type: 'media',
              id: 'writing-export-menu',
              caption: 'The document export menu: citation style options above Word, PDF, Markdown and BibTeX formats.',
              alt: 'Export dropdown with citation styles including Notes, APA, Harvard, MLA, IEEE and Chicago, and format choices for Word, PDF, Markdown and BibTeX.',
              mock: { kind: 'modal', title: 'Download document', labels: ['Citation style: APA / Harvard / MLA / IEEE / Chicago', 'Word (.docx)', 'PDF (.pdf)', 'Markdown (.md)', 'BibTeX (.bib)'] },
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'Document export vs project export',
              body: 'This menu exports one document. To back up the whole project — canvas, all documents, library items, comments and optionally original files — use Export from the header’s More tools menu.',
            },
          ],
        },
        {
          id: 'export-try',
          title: 'Try it: a submission-ready check',
          blocks: [
            {
              type: 'try',
              title: 'Export one document twice',
              body: 'Export your draft as Word with APA and as PDF with your formatting profile. Open both files and check that footnotes, references and margins match what you expect before submitting.',
            },
          ],
        },
      ],
      takeaway: 'Canvas Sync shows where map and draft drifted apart and never rewrites prose without a diff. Export resolves citations from verified library metadata.',
    },
  ],
};
