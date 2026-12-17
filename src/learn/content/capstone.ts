import type { Track } from '../types';

export const capstoneTrack: Track = {
  id: 'capstone',
  title: 'Capstone: one study, start to finish',
  kicker: 'Capstone',
  summary: 'Follow the running example end to end — question, evidence, method, writing and checks — and apply the same moves to your own project.',
  outcome: 'You can take a research question from a blank project to a checked, exportable draft without losing the links between claims and sources.',
  color: 'question',
  lessons: [
    {
      slug: 'frame-the-study',
      title: 'Frame the question and design the study',
      summary: 'Turn “later school start times” into a precise problem, objectives, variables and a coherent methodology — and let Checks point out the gaps.',
      minutes: 10,
      objectives: [
        'Build a framing branch from a topic using Problem framing cards and the right relations',
        'Use the methodology diagnostic and consistency checks to settle the design',
        'Read the stages panel and Research Review to see what the study still lacks',
      ],
      sections: [
        {
          id: 'the-question',
          title: 'Start with a question you can answer',
          blocks: [
            {
              type: 'p',
              text: 'Our example asks: **Does moving a school start time from 7:45 to 8:45 improve sleep and grades in 15–16-year-olds?** It is already a reasonable question, but it contains several things a study must separate: the intervention (a later start), the outcomes (sleep and grades), the population (15–16-year-olds) and the comparison (same students before and after, plus a neighbouring year group). All names, numbers and sources in this capstone are illustrative.',
            },
            {
              type: 'steps',
              items: [
                { title: 'Create the project', body: 'Choose **New Project**, name it “Later school start times”, and pick **I have a topic** in the intake. Enter “Later school start times and adolescent sleep and grades”.' },
                { title: 'Write the problem statement', body: 'Add a **Problem statement** card: “Many secondary schools start before 8:00, while adolescent sleep cycles shift later, so students arrive sleep-deprived.” Keep it factual and one idea per card.' },
                { title: 'Add a research question', body: 'Add a **Research question** card with the question above and connect it to the problem with **addresses**.' },
                { title: 'Add objectives and a hypothesis', body: 'Add two **Objective** cards (general and specific) connected to the question, and a **Hypothesis** card stating that weekday sleep will rise by at least 30 minutes and grades will not fall.' },
                { title: 'Name the variables', body: 'Add a **Variable** card for school start time (independent), weekday sleep duration and grade average (dependent), plus prior attainment and bedtime routine as controls. Connect the hypothesis to the variables it involves.' },
              ],
            },
            {
              type: 'media',
              id: 'capstone-framing-branch',
              caption: 'The framing branch: Problem statement → Research question → Objectives and Hypothesis, with Variable cards attached.',
              alt: 'Canvas branch showing a problem statement card connected to a research question, two objectives, a hypothesis and variable cards.',
              mock: { kind: 'canvas', title: 'Framing', labels: ['Problem · Early starts', 'Question · Sleep & grades?', 'Objective · Measure sleep change', 'Hypothesis · +30 min sleep', 'Variable · Start time (IV)'] },
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Watch what Checks says now',
              body: 'Open Checks and you may already see “question without objective” or “hypothesis without variable” if a link is missing. Those checks are not criticism — they are the rule engine reading your graph back to you.',
            },
          ],
        },
        {
          id: 'the-design',
          title: 'Settle a design that fits the question',
          blocks: [
            {
              type: 'p',
              text: 'Our example uses a quasi-experimental design: two year groups in one school, with one group moving to 8:45 after a term and the other staying at 7:45, comparing sleep and grades before and after. That is a real design with real limits; the point of the methodology cards is to make it explicit.',
            },
            {
              type: 'p',
              text: 'Open **Methodology** from the rail. In the drawer, answer the three questions: primary inquiry goal **Evaluate a treatment or intervention**, data **Both**, constraints “one school, two year groups, one term, no random assignment of students”. Choose **Propose a methodology**.',
            },
            {
              type: 'list',
              items: [
                'A **Research approach** candidate says Mixed methods; accept it or change it.',
                'A **Research design** candidate says Quasi-experimental, with a justification and a ruled-out randomised controlled trial because the timetable is set for the whole year group. Read both before accepting.',
                '**Target population**, **Sample & strategy** (stratified by year group, target n=240) and **Data collection procedure** candidates follow.',
                'An **Instrument** card for a weekday sleep diary and a short grades-and-bedtime questionnaire arrives, with separate **Instrument item** cards.',
                '**Analysis technique**, **Validity & trustworthiness** (pilot the diary, compare diary with a subsample of wearable data if available), **Ethical consideration** (consent from students and parents, anonymity, right to withdraw) and experiment cards for the condition and protocol complete the branch.',
              ],
            },
            {
              type: 'media',
              id: 'capstone-method-diagnostic',
              caption: 'The Methodology drawer with the three-question diagnostic filled in and candidate cards showing justification and ruled-out alternatives.',
              alt: 'Methodology drawer showing inquiry goal, data type, constraints, and candidate methodology cards with justification text.',
              mock: { kind: 'panel', title: 'Methodology & Experimental Design', labels: ['Goal · Evaluate intervention', 'Data · Both', 'Constraints · one school, one term', 'Design · Quasi-experimental', 'Ruled out · RCT', 'Accept'] },
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Accept only what you can actually do',
              body: 'If your school will not release grade data, do not accept an analysis card that requires it. Edit the card, dismiss the candidate, or change the objective. Checks will remind you if an objective has no instrument item measuring it.',
            },
          ],
        },
        {
          id: 'connect-and-check',
          title: 'Connect the method and read the gaps',
          blocks: [
            {
              type: 'p',
              text: 'Connect the cards so the design reads as sentences: design **uses-sample** sample, sample **samples** population, procedure **collects-with** instrument, instrument **contains-item** items, items **measure** variables, analysis **analyzes-with** the variables it examines, ethics **safeguards** the sample and procedure. A connector that does not fit the card types turns dotted — fix it or justify it.',
            },
            {
              type: 'p',
              text: 'Open **Research stages**, focus **Methodology**, and read **Next steps**. It may point at an instrument item with no objective, or an analysis technique that does not match the data you described. Open **Review** and filter to **Missing or broken** to see the same issues grouped with the rest of the project.',
            },
            {
              type: 'try',
              title: 'Run the first half of your own project',
              body: 'On your own project, add a Problem statement, Research question, one Objective, one Hypothesis, the variables and a Research design card. Run the methodology diagnostic and connect every method card you accept.',
              action: { label: 'Open a project', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'A testable study has a problem, question, objectives, hypothesis, variables and a design that fits its constraints. Checks will tell you where the sentences do not link.',
    },
    {
      slug: 'build-evidence',
      title: 'Read the literature, collect evidence and interpret',
      summary: 'Add sources to the library, extract anchored findings with the reader, compare findings with the literature and turn them into interpretations that stay grounded.',
      minutes: 10,
      objectives: [
        'Add sources, read them in Root and extract anchored findings',
        'Build a Source → Finding → Theme → Interpretation structure and compare it with the literature',
        'Record data-stage findings and limitations while Data & Analysis is still coming soon',
      ],
      sections: [
        {
          id: 'library-and-reading',
          title: 'Bring in the sources that matter',
          blocks: [
            {
              type: 'p',
              text: 'Open the **Evidence Library** from the rail and add the sources you plan to use: the illustrative Riverside District study as a PDF, a systematic review of adolescent sleep by DOI, and the school district’s start-time report by URL. Check each entry’s content state and fix any missing metadata under **Metadata and verification**.',
            },
            {
              type: 'p',
              text: 'Include the sources that belong in this project. Open **Quality and project inclusions**, set source quality, and rate relevance for this project. Then open a source in the reader — **More tools → Read web page** or click read on the library entry — and select the sentence that carries a claim.',
            },
            {
              type: 'media',
              id: 'capstone-reader-extract',
              caption: 'The source reader with the sentence about sleep duration selected, showing Paper_Text actions for Finding, Use passage and Dimension.',
              alt: 'Source reader over a paper with a highlighted sentence and a floating bar offering Finding, Use passage and Dimension.',
              mock: { kind: 'split', title: 'Source reader', labels: ['Riverside District Sleep Study', '“students with the later start slept 34 minutes longer”', 'Finding', 'Use passage', 'Dimension'] },
            },
            {
              type: 'list',
              items: [
                'Choose **Finding** to turn the selected sentence into a quoted Finding card connected to its Source with **extracted-from** and carrying a passage anchor.',
                'In **Paper_Text** mode, **Dimension** files the passage into a structured evidence dimension on the library entry, where you can accept or reject AI-extracted evidence items.',
                'In the library entry, run **Extract evidence** if you want proposed items across the paper’s context, methods and findings — accept only the ones you have checked against the quote.',
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'The illustrative findings',
              body: 'From the Riverside study we extract: “Students with the later start slept 34 minutes longer on school nights.” From the review: “Later starts are associated with small improvements in attendance, with mixed evidence on grades.” From the district report: “Grade averages rose by 0.2 in the first term after the change, but the report notes no control group.”',
            },
          ],
        },
        {
          id: 'data-findings',
          title: 'Record what your own data shows',
          blocks: [
            {
              type: 'p',
              text: 'Data & Analysis is still marked **Soon** in the rail, so no dataset is imported into Root. Record your own results as **Finding** cards with the numbers and scope in the title or notes, and connect each one to the Analysis technique card that produced it. For our example: “Weekday sleep rose by 34 minutes (n=118 diary completers)”, “Grade average changed by +0.09, not statistically significant”, “Sleep duration correlated with grade change at r=0.21”.',
            },
            {
              type: 'p',
              text: 'Create **Theme** cards for patterns that recur across the literature findings and your own, such as “Sleep duration” and “Grade evidence is mixed”, and connect findings to them. Keep a **Finding** for a conflicting result on the canvas too: the review’s mixed grade evidence is not an inconvenience; it is the conversation your discussion needs to have.',
            },
            {
              type: 'media',
              id: 'capstone-evidence-map',
              caption: 'The evidence map: sources on the left feeding quoted findings, a Theme grouping sleep findings, and a conflicting finding connected with conflicts-with.',
              alt: 'Canvas showing Source cards connected to Finding cards grouped under Theme cards, including a finding connected with a conflicts-with relation.',
              mock: { kind: 'canvas', title: 'Evidence map', labels: ['Source · Riverside 2023', 'Finding · +34 min sleep', 'Finding · Grades mixed', 'Theme · Sleep duration', 'Finding · Own data +34 min'] },
            },
          ],
        },
        {
          id: 'compare-interpret',
          title: 'Compare with literature and interpret honestly',
          blocks: [
            {
              type: 'p',
              text: 'Select a Finding and choose **Compare with literature** in the inspector, or open the Interpretation drawer from the stages panel. Select the findings from your own data and the literature and run the comparison. Read the **Limitations** list first, then the grounded synthesis, then each proposed comparison and its passage anchor.',
            },
            {
              type: 'steps',
              items: [
                { title: 'Accept the links the passage supports', body: 'Accept **consistent-with** between your sleep finding and the Riverside finding. Accept **consistent-with** between “grades mixed” and the review’s sentence about mixed evidence. Dismiss any comparison whose quote does not support it.' },
                { title: 'Edit or write interpretations', body: 'Accept an interpretation proposal only after rewriting it in your own words: “A later start is associated with longer sleep in this sample, consistent with prior district evidence; grade effects remain uncertain and may depend on implementation.”' },
                { title: 'Add limitations as cards', body: 'Create **Limitation** cards — “Single school, one term”, “Self-reported sleep diary”, “No random assignment; year groups may differ” — and connect each with **notes-limitation** to the interpretation or conclusion it qualifies.' },
                { title: 'Run Checks again', body: 'Open Checks and resolve anything missing: a finding with no source, an interpretation with no finding behind it, a conclusion that ignores the conflicting grade finding.' },
              ],
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Do not let the synthesis write your conclusion',
              body: 'The comparison summarises what the passages say; it does not know your study’s constraints. If the synthesis says “later starts improve grades” but your own result was not significant, your conclusion must say so. Edit the interpretation until it is true for your whole map.',
            },
            {
              type: 'try',
              title: 'Compare one of your findings',
              body: 'Pick a finding in your own project, connect it to a source if it has none, then run Compare with literature and accept or dismiss each proposal after reading its passage.',
              action: { label: 'Open your library', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'Sources become anchored findings, findings become themes and interpretations, and literature comparison keeps your interpretation honest — including the findings that conflict.',
    },
    {
      slug: 'write-and-submit',
      title: 'Write, check, review and export',
      summary: 'Draft the document from the map, apply institutional formatting, resolve canvas sync, run the final checks and export a submission-ready file.',
      minutes: 10,
      objectives: [
        'Draft a structured document from your branch and cite ideas and sources correctly',
        'Generate a literature review chapter, attach a formatting profile and resolve sync alerts',
        'Run Research Review and Integrity, share for feedback, complete the academy and export the final files',
      ],
      sections: [
        {
          id: 'draft',
          title: 'Draft from the map, not from a blank page',
          blocks: [
            {
              type: 'p',
              text: 'In **Split** view (Alt+2), open the Writing start page and choose the **Academic dissertation / thesis** template or draft from a selected branch. For our example, select the framing branch and choose **Draft from the canvas** so the outline follows Problem → Question → Objectives → Hypothesis; then open the start page again and draft from the evidence branch for the literature and findings headings.',
            },
            {
              type: 'p',
              text: 'Write the prose in your own words. Where you state a finding, cite the card with `@`, and where you cite a source, choose the library entry. Drag a card into the document when its structured fields are useful. The document header shows the word count and outline; use `/` for headings, tables, quotes and lists, and the bubble menu for formatting or **Make idea** when a sentence in the draft belongs on the canvas.',
            },
            {
              type: 'media',
              id: 'capstone-split-writing',
              caption: 'Split view near the end of the project: the evidence map on the left and the draft on the right with citations to findings and library sources.',
              alt: 'Split view with an evidence canvas on the left and a research draft with cited findings and an outline panel on the right.',
              mock: { kind: 'split', title: 'Draft · Findings', labels: ['Canvas · evidence map', 'Finding · +34 min sleep', '3.1 Sleep duration', 'Weekday sleep rose by 34 minutes [@Finding]', 'Outline · 2,480 words'] },
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Paragraph by paragraph',
              body: 'A good structure for the discussion: state the finding, set it beside the literature using the accepted comparisons, name the limitation, then make the interpretation. Each of those pieces already exists on your canvas, so the paragraph is mostly about saying them clearly.',
            },
          ],
        },
        {
          id: 'chapters-formatting',
          title: 'Chapters, formatting and canvas sync',
          blocks: [
            {
              type: 'p',
              text: 'Open the chapter generator from the document header and generate a literature review chapter in **Narrative** style, focused on sleep and grade outcomes. Read it as a draft: keep the structure, rewrite sentences that do not sound like you, and check every citation opens the right card or library entry. Place the chapter into the document where it belongs.',
            },
            {
              type: 'p',
              text: 'Next, open the formatting drawer and upload your department’s guidelines PDF. Review each extracted rule with its quoted clause: page size, margins, font and size, line spacing, referencing style and abstract word limit. Correct anything the extractor misread, choose **Confirm profile**, and read the validation list. Unconfirmed profiles are clearly marked and are not treated as authoritative.',
            },
            {
              type: 'p',
              text: 'If you edit a finding or interpretation after drafting, the **Canvas Sync** banner shows which anchored sections were affected. For each one, read what changed, preview the paragraph-level diff, and either regenerate deliberately or mark it reviewed. Free prose outside anchored sections is never touched.',
            },
            {
              type: 'media',
              id: 'capstone-sync-formatting',
              caption: 'A Canvas Sync banner above the editor listing an affected section, with the formatting validation checklist open beside the document.',
              alt: 'Document editor with a Canvas Sync banner listing affected sections and a formatting validation panel showing rules and compliance.',
              mock: { kind: 'split', title: 'Canvas Sync', labels: ['1 section needs review', 'Affected by canvas edit · Findings', 'Preview changes', 'Formatting · Abstract 280/300 words', 'Referencing · APA 7'] },
            },
          ],
        },
        {
          id: 'final-checks',
          title: 'The final pass: Checks, Review, Integrity',
          blocks: [
            {
              type: 'p',
              text: 'Before export, do three passes in order:',
            },
            {
              type: 'steps',
              items: [
                { title: 'Checks and Research Review', body: 'Open Review and clear everything under **Missing or broken**: sources with missing metadata, evidence connectors without a passage, conclusions with no evidence. Read **Worth strengthening** and **For you to decide**, fix what is real, and leave the rest with a note for your supervisor.' },
                { title: 'Integrity', body: 'Open **Integrity & sources**. Read section A to see every AI contribution and check you have edited the ones you kept. Check section B for unresolved sources and duplicates and section E for every limitation connector. Export the Research Review Markdown if you want a record of the issues found and resolved.' },
                { title: 'Share for feedback', body: 'Invite your supervisor as a supervisor, let them comment on specific findings and conclusions, resolve the threads, and reply to any open question before submitting.' },
                { title: 'Final read', body: 'Read the whole document once in Write view (Alt+3). Confirm the abstract is within the limit, the references resolve, and the conclusion does not claim more than the findings and limitations support.' },
              ],
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'What Root cannot tell you',
              body: 'Root does not know your department’s unwritten rules, your data’s quirks or whether your argument is interesting. Checks, Review and Integrity show what can be traced and what needs attention; the academic judgement is yours.',
            },
          ],
        },
        {
          id: 'export-and-finish',
          title: 'Export and keep a record',
          blocks: [
            {
              type: 'p',
              text: 'Open the document export menu in the document header. Choose the citation style your department requires and export the formats you need: **Word (.docx)** for submission or supervisor edits, **PDF (.pdf)** with your confirmed formatting profile applied, **Markdown (.md)** for your own archive, and **BibTeX (.bib)** if your reference manager needs the cited sources.',
            },
            {
              type: 'p',
              text: 'Then back up the whole project: **More tools → Export project…** as a ZIP archive with **Include original source files** ticked. Keep it somewhere you control. If you later revise the work, restore a snapshot from Version history or continue from the map — the export is yours either way.',
            },
            {
              type: 'media',
              id: 'capstone-export',
              caption: 'The document export menu with a citation style selected and Word, PDF, Markdown and BibTeX formats, alongside the project export dialog.',
              alt: 'Document export menu showing citation styles and file formats, with a project export dialog offering ZIP and JSON.',
              mock: { kind: 'modal', title: 'Download document', labels: ['Citation style · APA', 'Word (.docx)', 'PDF (.pdf)', 'Markdown (.md)', 'BibTeX (.bib)'] },
            },
            {
              type: 'try',
              title: 'Finish the academy',
              body: 'Mark this lesson complete, then open your own project and do the final pass: clear Missing or broken, check Integrity, export the document and back up the project. You now know every surface of Root — return to any track from the academy home page whenever you need a refresher.',
              action: { label: 'Back to the academy', to: '/learn' },
            },
          ],
        },
      ],
      takeaway: 'A submission-ready project has a document drafted from the map, a confirmed format, cleared missing-or-broken checks, a read Integrity drawer and an export you control.',
    },
  ],
};
