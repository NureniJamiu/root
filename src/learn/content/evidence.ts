import type { Track } from '../types';

export const evidenceTrack: Track = {
  id: 'evidence',
  title: 'Evidence & sources',
  kicker: 'Evidence',
  summary: 'Build a personal library, read sources in Root, extract passages and connect real evidence to your claims.',
  outcome: 'Every important claim on your canvas can point to a source and the exact passage behind it.',
  color: 'evidence',
  lessons: [
    {
      slug: 'library-basics',
      title: 'Build your Evidence Library',
      summary: 'Add papers by PDF, DOI, URL or reference file, search a scholarly registry, and keep the library useful across projects.',
      minutes: 8,
      objectives: [
        'Add sources in each of the ways the library supports and understand what happens on import',
        'Read content states, duplicate notices and import reports',
        'Select sources to export references and use Project inclusions to see where a source is used',
      ],
      sections: [
        {
          id: 'what-library-is',
          title: 'One library, many projects',
          blocks: [
            {
              type: 'p',
              text: 'The **Evidence Library** is your personal collection of sources. A source is stored once and can be included in any of your projects. Other people you share a project with can see the sources the project cites, but never your library as a whole.',
            },
            {
              type: 'p',
              text: 'Open it from the rail or press `Alt+4`. Each row shows the title, authors, year and container as plain text, one content-state label, the source quality, and its project inclusions with relevance where set.',
            },
            {
              type: 'media',
              id: 'evidence-library-list',
              caption: 'The Evidence Library: entry points at the top, then one row per source with its content state, quality and project inclusions.',
              alt: 'Evidence Library screen with controls to upload a PDF, import references, add by DOI or URL, search a registry, and a list of sources.',
              mock: { kind: 'list', title: 'Evidence Library', labels: ['Riverside District Sleep Study · Full text', 'Adolescent sleep review · Reference only', 'School start times and attainment · Full text', 'Sleep hygiene guidance · Processing'] },
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'Why a library separate from the canvas?',
              body: 'Reading happens before you know where a source belongs. Keeping sources in a library means you can collect, read and extract now, then include only the ones that belong in each project.',
            },
          ],
        },
        {
          id: 'adding-sources',
          title: 'Six ways to add a source',
          blocks: [
            {
              type: 'features',
              items: [
                { name: 'Upload a PDF', tag: 'Full text', text: 'Root stores the PDF, extracts its text and makes it available for reading and passage extraction. Large or awkward PDFs may finish as processing and then full text.' },
                { name: 'Import BibTeX or RIS', tag: 'Reference file', text: 'Bring in a reference manager export. An import report shows how many were added, how many matched existing entries and which were skipped, with the raw line for any skipped reference.' },
                { name: 'Add by DOI', tag: 'Metadata', text: 'Paste a DOI and Root looks up the metadata. The entry starts as reference only until you attach a PDF.' },
                { name: 'Add by URL', tag: 'Web source', text: 'Add a web page or report link. You can read it in the source reader later.' },
                { name: 'Search a scholarly registry', tag: 'Search', text: 'Search by title or keywords and add a result directly. Open-access badges tell you when a free full text exists.' },
                { name: 'Discover papers', tag: 'Pro', text: 'The Discover papers control suggests works from the scholarly registry that fit your project’s topic and questions. It needs a project with some framing, and is a Pro feature.' },
              ],
            },
            {
              type: 'p',
              text: 'If you add something Root already has, a duplicate notice names the existing entry and offers **Open** instead of silently creating a second copy. During imports, matched references are merged with the existing entry rather than added twice.',
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Adding the illustrative Riverside study',
              body: 'Paste its DOI and Root creates a reference-only entry. Because the methods section matters for your methodology chapter, attach the PDF next. Once text is extracted, the row changes from **Reference only, no text** to **Full text**.',
            },
          ],
        },
        {
          id: 'export-and-inclusions',
          title: 'Export references and see where a source is used',
          blocks: [
            {
              type: 'p',
              text: 'Tick the checkboxes beside entries (or use **Select all**) and choose **Export BibTeX** or **Export RIS**. This exports the selected references, not their PDFs, and is separate from exporting a whole project.',
            },
            {
              type: 'p',
              text: 'Each row expands its **Project inclusions**: the project name, inclusion status, origin (whether you or AI proposed it), any AI reason, and a separately labelled **Relevance** for that project. A source can be highly relevant to one project and excluded from another.',
            },
            {
              type: 'p',
              text: 'While any entry is processing, the library refreshes its rows automatically and stops polling once no jobs are active. A failed entry keeps a compact **Retry** action and its failure reason, so one bad PDF does not block the rest of your library.',
            },
          ],
        },
        {
          id: 'try-library',
          title: 'Try it: three sources in three minutes',
          blocks: [
            {
              type: 'try',
              title: 'Start your own library',
              body: 'Add one PDF you already have, one source by DOI or URL, and one from a registry search. Check the content state of each and export the three as BibTeX.',
              action: { label: 'Open the Evidence Library', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'The library is where sources live between projects. Add them early, check import reports, and use inclusions to decide what each project actually uses.',
    },
    {
      slug: 'library-entry',
      title: 'Read and verify an entry in detail',
      summary: 'Open a source to check its metadata, attach a missing PDF, read extracted evidence dimensions and decide how it belongs in a project.',
      minutes: 7,
      objectives: [
        'Verify an entry’s metadata and resolve mismatches or missing citation fields',
        'Attach a PDF to a reference-only entry and read its page notes and abstract',
        'Work with evidence dimensions and items, quality, relevance and project inclusions',
      ],
      sections: [
        {
          id: 'opening-entry',
          title: 'The entry panel',
          blocks: [
            {
              type: 'p',
              text: 'Click an entry’s title to open its detail panel beside the list. At the top you see the title, content state (for example **Reference only, no text**, **Processing**, **Full text** or **Failed**) and verification status. The panel is where you fix metadata before it reaches a citation.',
            },
            {
              type: 'media',
              id: 'evidence-entry-detail',
              caption: 'An entry in detail: content state and verification at the top, metadata and verification form, then evidence dimensions, quality and project inclusions.',
              alt: 'Library entry detail panel with metadata fields, a verify button, evidence dimensions and project inclusion controls.',
              mock: { kind: 'list', title: 'Entry details', labels: ['Riverside District Sleep Study (2023)', 'Full text · Verified', 'Metadata & verification', 'Evidence dimensions', 'Quality & project inclusions'] },
            },
          ],
        },
        {
          id: 'metadata-verification',
          title: 'Metadata, verification and missing fields',
          blocks: [
            {
              type: 'p',
              text: 'Open **Metadata and verification** to check authors, year, title, container, DOI and other citation fields. A **Verify** action checks the entry against its source identifiers; if fields disagree, a mismatch panel shows what differs so you can decide which value is right.',
            },
            {
              type: 'p',
              text: 'If required citation fields are missing, Root says which ones. Incomplete citations are not silently accepted: they appear in **Checks** and **Integrity** until fixed. Correct metadata here once and every citation and export uses the corrected version.',
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Check before you cite',
              body: 'A DOI lookup can return the wrong edition, a preprint rather than the published article, or an author list with initials only. Verification is a prompt to look, not a guarantee.',
            },
          ],
        },
        {
          id: 'pdf-and-extraction',
          title: 'Attach a PDF and extract evidence',
          blocks: [
            {
              type: 'p',
              text: 'For a reference-only entry, the panel shows a banner offering **Attach PDF**. You can also upload a PDF straight from the list row. Once text is attached, use **Extract evidence** to have AI mine the source for structured evidence items — each item is a proposal with a quoted passage and a confidence label, never a silent fact.',
            },
            {
              type: 'p',
              text: 'Evidence is organised into **dimensions** such as the study’s context, methods or findings. For each dimension you can:',
            },
            {
              type: 'list',
              items: [
                'Read proposed items, edit the text, change the item kind or confidence, and add a variable role where relevant.',
                '**Accept** or **Reject** each proposal individually, or **Accept all** in a dimension and undo that single step if you change your mind.',
                '**Mark as checked** on accepted items once you have compared the quote with the paper.',
                'Jump to the quoted passage in the paper text when a provenance link is available.',
              ],
            },
            {
              type: 'p',
              text: 'Without text attached, AI extraction is unavailable and says so. Page notes, abstract and any OCR or cut-off warnings appear near the top so you know how good the extracted text is.',
            },
          ],
        },
        {
          id: 'quality-inclusions',
          title: 'Quality, relevance and inclusions',
          blocks: [
            {
              type: 'p',
              text: '**Source quality** lets you mark how strong the source is (for example peer-reviewed, grey literature or unknown). It is your assessment, shown on the entry and used to inform checks that talk about evidence quality.',
            },
            {
              type: 'p',
              text: 'Under **Quality and project inclusions**, each project that includes the source gets its own **Relevance** rating, separate from quality. A brilliant paper can still be low relevance to a particular question. Candidate inclusions proposed automatically can be **Accepted** or **Rejected**; you can also include the entry in the project that is currently active.',
            },
            {
              type: 'p',
              text: 'Deleting a library entry is permanent and removes its stored file, extracted items and annotations. Root asks first and names every project that currently includes it, so you know what will lose its source.',
            },
            {
              type: 'try',
              title: 'Verify one real source',
              body: 'Open an entry in your library, check the metadata against the paper, mark its quality, and accept or reject any evidence proposals you find.',
              action: { label: 'Open your library', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'An entry is more than a citation: fix its metadata, attach the text, accept only evidence you have checked, and keep quality separate from relevance.',
    },
    {
      slug: 'source-reader',
      title: 'Read closely with the source reader',
      summary: 'Read web pages and PDFs inside Root, select a passage and turn it into a quoted finding or question with a passage anchor.',
      minutes: 7,
      objectives: [
        'Open the source reader on a web page, PDF or pasted text',
        'Extract a selected passage as a Finding or Question with a traceable anchor',
        'Read a library paper in Paper_Text mode and use a passage for a connector or an evidence dimension',
      ],
      sections: [
        {
          id: 'opening-reader',
          title: 'Opening the reader',
          blocks: [
            {
              type: 'p',
              text: 'Open the reader from **More tools → Open reader** in the header. The reader slides over the canvas without leaving the project. It can show three kinds of text:',
            },
            {
              type: 'features',
              items: [
                { name: 'A web page or PDF link', tag: 'Address', text: 'Paste an article, page or PDF address. The server fetches the page and gives the reader plain text blocks, so nothing from the page runs as markup in your browser.' },
                { name: 'A dropped PDF', tag: 'File', text: 'Drag a PDF onto the reader or use the file picker to read it directly.' },
                { name: 'Pasted text', tag: 'No link needed', text: 'Paste the text of a page or book section when Root cannot fetch it, for example a paywalled article you have open elsewhere.' },
              ],
            },
            {
              type: 'media',
              id: 'evidence-source-reader',
              caption: 'The source reader over the canvas with a passage selected and the dark “Extract as Finding / Question” bar floating above it.',
              alt: 'Source reader displaying an article with a highlighted sentence and a floating bar offering Extract as Finding or Question.',
              mock: { kind: 'split', title: 'Source reader', labels: ['Riverside District Sleep Study', '…students with the later start slept 34 minutes longer on school nights…', 'Extract as Finding', 'Extract as Question'] },
            },
          ],
        },
        {
          id: 'extracting',
          title: 'Extract a passage as a finding or question',
          blocks: [
            {
              type: 'steps',
              items: [
                { title: 'Select the exact words', body: 'Highlight the sentence or phrase in the reader. Keep the selection to one claim; you can extract again for another claim.' },
                { title: 'Choose Finding or Question', body: 'The floating bar offers both. A Finding becomes an evidence-style card quoting the passage. A Question becomes an open question raised by what you read.' },
                { title: 'Let Root make the links', body: 'Root adds the quoted card to the canvas together with a Source card for the page, connected with **extracted-from**, and stores a passage anchor with the quote, page or location, and source.' },
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'From a sentence to a traceable card',
              body: 'Select “students with the later start slept 34 minutes longer on school nights”. Choose **Finding**. The card title quotes the sentence, the Source card is the Riverside study, and a later click on the passage anchor opens the reader at that exact spot.',
            },
            {
              type: 'p',
              text: 'A passage anchor is what makes a claim checkable. When a card carries an anchor, the inspector offers **Read passage**, which opens the source at the selected text, and warns you if the stored passage no longer matches the current version of the text.',
            },
          ],
        },
        {
          id: 'paper-text-mode',
          title: 'Reading a library paper: Paper_Text mode',
          blocks: [
            {
              type: 'p',
              text: 'When a source is a library entry with full text, the reader opens it in **Paper_Text mode** instead of fetching a URL. The same selection bar gains extra actions:',
            },
            {
              type: 'list',
              items: [
                '**Use passage** attaches the selected passage to a connector you are editing, so a “supports” arrow can carry its own evidence.',
                '**Finding** turns the passage into a quoted finding card, available when the entry has an accepted inclusion in the current project, and connects it to the source.',
                '**Dimension** files the passage as an evidence item inside a structured dimension of the library entry.',
              ],
            },
            {
              type: 'p',
              text: 'If the entry has more than one stored text version, a small version label shows which one you are reading. If a stored passage does not match the paper text, the reader says so rather than highlighting the wrong words.',
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Quote first, paraphrase later',
              body: 'Extracting the exact sentence keeps the anchor honest. When you write about it in a document, paraphrase in your own words and cite the card — the quoted card stays on the canvas as the receipt.',
            },
          ],
        },
        {
          id: 'reader-try',
          title: 'Try it: one passage, two cards',
          blocks: [
            {
              type: 'try',
              title: 'Extract from something you are reading',
              body: 'Open the reader, paste a short passage from a source in your library, and extract it once as a Finding and once as a Question. Then press the finding’s passage anchor to see the reader jump back to the quote.',
            },
          ],
        },
      ],
      takeaway: 'The reader turns reading into anchored evidence: select the exact words, choose Finding or Question, and the source, quote and connector arrive together.',
    },
    {
      slug: 'evidence-on-canvas',
      title: 'Evidence cards, themes and literature comparisons',
      summary: 'Use Source, Theme and Interpretation cards on the canvas, read the inspector’s evidence check, and compare a finding with your library.',
      minutes: 7,
      objectives: [
        'Structure evidence with Source, Finding, Theme and Interpretation cards',
        'Use the inspector to check evidence behind a card and see which documents cite it',
        'Run or read a literature comparison from a finding card',
      ],
      sections: [
        {
          id: 'evidence-cards',
          title: 'Source, Theme and Interpretation',
          blocks: [
            {
              type: 'p',
              text: 'Evidence cards give your argument a shape. A **Source** card stands for one real source in your library or on the web. A **Finding** is something learned from a source or from your data. A **Theme** groups findings that share an idea. An **Interpretation** says what a group of findings means — and must be backed by findings, not by wishes.',
            },
            {
              type: 'p',
              text: 'An **Interpretation** card that has no finding behind it is flagged. A **Theme** with no supporting evidence is flagged. A **Conclusion** rests on findings; if it has no supporting evidence, the evidence check says so.',
            },
            {
              type: 'media',
              id: 'evidence-canvas-map',
              caption: 'A source branch on the canvas: Source → Finding → Theme → Interpretation, with the inspector showing the selected finding’s evidence check and literature comparison.',
              alt: 'Canvas showing a Source card connected to quoted findings, grouped under a Theme, with an inspector panel showing evidence details and a Compare with literature button.',
              mock: { kind: 'canvas', title: 'Evidence branch', labels: ['Source · Riverside study', 'Finding · +34 min sleep', 'Finding · Grades +0.2', 'Theme · Sleep duration'] },
            },
          ],
        },
        {
          id: 'inspector',
          title: 'What the inspector shows for evidence',
          blocks: [
            {
              type: 'p',
              text: 'Select a card to open the read-only inspector on the right. For evidence cards it brings together everything connected to that idea:',
            },
            {
              type: 'features',
              items: [
                { name: 'Source', tag: 'Reference', text: 'For a Source card or a quoted finding: the full reference, a button to read the source, and an open-link control when there is a URL.' },
                { name: 'Evidence check', tag: 'Live', text: 'Checks relevant to this card. When no card is selected, the inspector shows an overview grouped by issue, such as conclusions with no evidence or findings nothing uses.' },
                { name: 'Literature comparisons', tag: 'Grounded', text: 'Comparisons already made between a finding and accepted library literature, with the passage anchors behind them.' },
                { name: 'In documents', tag: 'Backlinks', text: 'Every document that cites this card, with a stale badge when the document was written against an older version of the idea. Click to jump to it, or insert the card into the open document.' },
                { name: 'Draft actions', tag: 'Writing', text: 'Draft a document from this branch, draft with AI from the branch (Pro), or research the card with AI where the type supports it.' },
              ],
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'The inspector is a reading view',
              body: 'To change a card’s title, notes or images, use the edit button in the inspector’s top-right corner. The inspector itself is for checking what the card is connected to and what cites it.',
            },
          ],
        },
        {
          id: 'compare-literature',
          title: 'Compare a finding with your literature',
          blocks: [
            {
              type: 'p',
              text: 'Select a **Finding** card and choose **Compare with literature** from the inspector (also available from the Interpretation drawer and from Stage 7 next steps). Root checks your finding against the accepted, verified library sources in the project, not against the open web.',
            },
            {
              type: 'p',
              text: 'The comparison proposes **consistent-with** and **conflicts-with** links between your finding and specific passages, each carrying a passage anchor. It also shows a short grounded synthesis and a list of limitations. You accept or dismiss each comparison; accepted links become connectors between the finding and the source card. Interpretation proposals are handled separately: edit, accept or dismiss them.',
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'A finding that partly conflicts',
              body: 'Your finding says sleep rose by 34 minutes. One source reports a 15-minute gain in a different age group: consistent in direction, different in size. Root proposes **consistent-with** and points at the passage, so your discussion can say where the studies agree and where they differ. The full workflow is in the interpretation lesson.',
            },
            {
              type: 'try',
              title: 'Check one claim from both sides',
              body: 'Pick a finding with a source anchor, open the inspector, and look at its evidence check. Then try Compare with literature if the project has an accepted library source.',
            },
          ],
        },
      ],
      takeaway: 'Source → Finding → Theme → Interpretation is the backbone of an evidence-backed argument. The inspector shows what backs a card, what cites it, and how it compares with the literature.',
    },
  ],
};
