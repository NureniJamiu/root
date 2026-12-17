import type { Track } from '../types';

export const methodologyTrack: Track = {
  id: 'methodology',
  title: 'Method & interpretation',
  kicker: 'Methodology',
  summary: 'Design a coherent method with the methodology workspace, export instruments, and compare your findings with the literature.',
  outcome: 'Your design cards and instruments fit your question, and your interpretations stay tied to findings and sources.',
  color: 'methodology',
  lessons: [
    {
      slug: 'methodology-workspace',
      title: 'The methodology workspace',
      summary: 'Run the three-question diagnostic, review AI-proposed methodology cards, and use consistency checks and explanations to fix design problems.',
      minutes: 8,
      objectives: [
        'Open the Methodology workspace and read its consistency checks',
        'Answer the goal, data and constraints diagnostic and review candidate cards',
        'Accept, edit or dismiss candidates, and apply suggested fixes to inconsistent cards',
      ],
      sections: [
        {
          id: 'opening',
          title: 'What the methodology workspace is for',
          blocks: [
            {
              type: 'p',
              text: 'Open **Methodology** from the rail (it is hidden or disabled in read-only shared projects). It opens as a drawer on the right, leaving your canvas visible. The workspace has three jobs: flag design cards that do not fit together, help you build a coherent set of methodology cards from your framing, and export finished instruments.',
            },
            {
              type: 'media',
              id: 'method-workspace',
              caption: 'The Methodology & Experimental Design drawer: consistency checks at the top, the three-question diagnostic below, then candidate methodology cards and instrument exports.',
              alt: 'Methodology drawer with a consistency check flagged at the top, inquiry goal choices, data kind selector and a text box for constraints.',
              mock: { kind: 'panel', title: 'Methodology & Experimental Design', labels: ['Consistency checks · 1', '1. Primary inquiry goal', '2. What kind of data?', '3. Constraints', 'Candidate methodology', 'Instruments'] },
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'It works without AI',
              body: 'Consistency checks are deterministic and always available. The diagnostic and candidate proposals use AI when a model is configured; without AI you can still add methodology cards by hand and use the checks.',
            },
          ],
        },
        {
          id: 'consistency-checks',
          title: 'Consistency checks and explanations',
          blocks: [
            {
              type: 'p',
              text: 'When your cards break a methodology rule, Root lists it at the top of the drawer with a short explanation and a **Show card** link to select the card on the canvas. Examples include a design category that clashes with your approach, a sample strategy that does not fit the population, an analysis technique that cannot answer the question, or an instrument item with no link to an objective or variable.',
            },
            {
              type: 'p',
              text: 'If AI is available, **Explain & suggest alternatives** asks for a plain-language explanation and one or more concrete fixes. Where a fix is a simple field change, Root offers **Apply** to patch the card. Nothing is applied automatically: read the reason, then choose.',
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'A design that does not fit the goal',
              body: 'Your goal is “Evaluate a treatment or intervention”, but your Research design card says “Survey”. The check flags the mismatch. An alternative may propose changing the design to quasi-experimental or changing the goal to measure relationships — only you know which study you are actually doing.',
            },
          ],
        },
        {
          id: 'diagnostic',
          title: 'The three-question diagnostic',
          blocks: [
            {
              type: 'steps',
              items: [
                { title: 'Choose your primary inquiry goal', body: 'Measure variables or relationships; explore lived experiences or context; evaluate a treatment or intervention; or combine quantitative and qualitative inquiry.' },
                { title: 'Say what kind of data you expect', body: 'Numerical/structured, interviews/text/observations, or both.' },
                { title: 'Add constraints', body: 'A short note about access, time, ethics or sample limits — for example “one school, one term, no random assignment”.' },
                { title: 'Propose a methodology', body: 'Root reads your objectives, research questions and variables alongside your answers and proposes candidate cards.' },
              ],
            },
            {
              type: 'p',
              text: 'Candidates arrive as **AI proposals** for cards such as Research approach, Research design, Target population, Sample & strategy, Instrument, Data collection procedure, Analysis technique, Validity & trustworthiness and Ethical consideration. Each candidate shows a **justification** and, where relevant, the **alternatives that were ruled out** so you can see the reasoning, not just the answer.',
            },
            {
              type: 'media',
              id: 'method-candidates',
              caption: 'A candidate methodology card with its justification and ruled-out alternatives, plus Edit, Dismiss and Accept controls.',
              alt: 'Methodology candidate proposal showing justification, ruled-out alternatives and options to edit, dismiss or accept.',
              mock: { kind: 'panel', title: 'Candidate methodology', labels: ['Research design · Quasi-experimental', 'Justification: compares a later start across two year groups', 'Ruled out: RCT (whole-school timetable)', 'Edit', 'Dismiss', 'Accept'] },
            },
          ],
        },
        {
          id: 'accept-edit',
          title: 'Accept, edit or dismiss',
          blocks: [
            {
              type: 'list',
              items: [
                '**Edit** opens the candidate’s fields inline, such as design category, sampling strategy or scale points. Change anything before accepting.',
                '**Dismiss** rejects that candidate. You can run the diagnostic again with different answers.',
                '**Accept** adds the card to the canvas with its AI provenance recorded, so it appears in the Integrity drawer.',
                'A candidate marked **Consistency-checked** has been tested against the rules before it was offered; it still deserves your reading.',
              ],
            },
            {
              type: 'p',
              text: 'The diagnostic can be rerun at any time with different answers. Rerunning does not delete cards you already accepted; it proposes a fresh set against your current framing.',
            },
            {
              type: 'try',
              title: 'Run the diagnostic on your own study',
              body: 'Open Methodology, answer the three questions honestly, and read every ruling before accepting a card. If a candidate does not match your access or ethics, edit it or dismiss it.',
              action: { label: 'Open a project', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'The methodology workspace pairs deterministic design checks with an AI diagnostic. Treat candidates as drafts: read the justification, edit the field, then decide.',
    },
    {
      slug: 'method-cards-and-instruments',
      title: 'Method cards, instruments and the data stage',
      summary: 'Connect methodology cards with the right relations, build an instrument item by item, export it, and record the data stage as you go.',
      minutes: 7,
      objectives: [
        'Use all the methodology card types and connect them with appropriate relations',
        'Build an instrument from instrument items and export it as Markdown, Word or JSON',
        'Record data collection and analysis honestly while Data & Analysis is still coming soon',
      ],
      sections: [
        {
          id: 'method-cards',
          title: 'The methodology toolkit',
          blocks: [
            {
              type: 'features',
              items: [
                { name: 'Research approach', tag: 'Paradigm', text: 'Quantitative, qualitative or mixed — the overall logic of inquiry.' },
                { name: 'Research design', tag: 'Blueprint', text: 'Experimental, quasi-experimental, correlational, descriptive, survey, case study, phenomenological, grounded theory, ethnographic, mixed sequential or concurrent, or other.' },
                { name: 'Target population', tag: 'Who', text: 'The broader group, organisations, artefacts or events the study speaks to, and the unit of interest.' },
                { name: 'Sample & strategy', tag: 'Who actually', text: 'Sampling strategy, such as stratified probability, purposive or snowball, plus an optional target size.' },
                { name: 'Instrument and Instrument item', tag: 'Tools', text: 'A questionnaire, interview guide, observation checklist, rubric, test battery or apparatus protocol, broken into individual items with response format, scale points and options.' },
                { name: 'Data collection procedure', tag: 'How', text: 'The mode and step-by-step administration: self-administered, interview, observation, archival, lab measurement or other.' },
                { name: 'Analysis technique', tag: 'Analysis', text: 'The planned analysis family, such as descriptive statistics, comparisons, correlation, regression, ANOVA, chi-square, thematic analysis or content analysis.' },
                { name: 'Validity & trustworthiness', tag: 'Rigour', text: 'What you will do to make the findings credible: piloting, triangulation, member checking, inter-rater checks, audit trail.' },
                { name: 'Ethical consideration', tag: 'Care', text: 'Consent, anonymity, safeguarding, data storage, right to withdraw and ethics approval.' },
                { name: 'Treatment / condition, Randomization scheme, Protocol step', tag: 'Experiments', text: 'For intervention studies: the conditions being compared, how participants are assigned, and the ordered steps of the protocol.' },
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Choosing the analysis in the sleep study',
              body: '“Paired t-test comparing each student’s sleep before and after the start-time change” records family **parametric comparison**. “Regression of grades on sleep duration, controlling for prior attainment” records **regression**. Connect each Analysis technique to the variables it examines with **analyzes-with**, and to the design it serves.',
            },
          ],
        },
        {
          id: 'method-relations',
          title: 'Connecting the design',
          blocks: [
            {
              type: 'p',
              text: 'The methodology relations let your design read like a sentence. Connect cards as you would explain the study to a supervisor:',
            },
            {
              type: 'table',
              headers: ['From', 'Relation', 'To'],
              rows: [
                ['Research design', 'uses-design / uses-sample', 'Approach, Sample & strategy'],
                ['Sample & strategy', 'samples', 'Target population'],
                ['Data collection procedure', 'collects-with', 'Instrument'],
                ['Instrument', 'contains-item', 'Instrument item'],
                ['Variable', 'measures', 'Instrument item'],
                ['Analysis technique', 'analyzes-with', 'Variable or design'],
                ['Ethical consideration', 'safeguards', 'Sample & strategy or data procedure'],
                ['Randomization scheme', 'assigns', 'Treatment / condition'],
              ],
            },
            {
              type: 'p',
              text: 'Relations that do not fit the card types are drawn dotted with a warning. Sometimes a card genuinely has no right partner yet — that is useful to see before data collection starts.',
            },
            {
              type: 'media',
              id: 'method-instrument',
              caption: 'A methodology branch on the canvas: design, sample, instrument and item cards connected with typed relations.',
              alt: 'Canvas branch of methodology cards for a quasi-experimental study, including design, sample, instrument and an instrument item.',
              mock: { kind: 'canvas', title: 'Methodology branch', labels: ['Design · Quasi-experimental', 'Sample · Stratified, n=240', 'Instrument · Sleep diary', 'Item · Weekday bedtime'] },
            },
          ],
        },
        {
          id: 'instruments-export',
          title: 'Export an instrument',
          blocks: [
            {
              type: 'p',
              text: 'Once an Instrument card has its items, the bottom of the Methodology drawer lists it under instruments. Each instrument can be exported in three formats:',
            },
            {
              type: 'list',
              items: [
                '**Markdown** for a clean editable document or appendix draft.',
                '**Word (.docx)** for printing, piloting or attaching to an ethics application.',
                '**JSON** for reuse, version control or importing into another tool.',
              ],
            },
            {
              type: 'p',
              text: 'The export includes the instrument’s items, response formats and scales, so what you hand to a participant is the same thing you designed on the canvas.',
            },
          ],
        },
        {
          id: 'data-stage',
          title: 'The data stage while Data & Analysis is Soon',
          blocks: [
            {
              type: 'p',
              text: 'Data & Analysis is visible in the rail but disabled. Root does not yet import datasets or run statistics. You can still keep the data stage honest on the canvas:',
            },
            {
              type: 'list',
              items: [
                'Add **Finding** cards for each result as you get it, with the numbers in the title or notes, and connect each finding to the method card or source it came from.',
                'Use **Source** cards for reports, datasets or documents that produced a finding, and attach screenshots or tables as images on the card.',
                'Keep the line between **collected** and **claimed** clear: a finding is what you observed; an interpretation is what you think it means.',
                'Use an Analysis technique card to record exactly which test or coding approach you used and why, so the method chapter matches what you did.',
              ],
            },
            {
              type: 'try',
              title: 'Build and export a mini instrument',
              body: 'Create an Instrument card with three Instrument items, connect each item to a Variable, then export the instrument as Word.',
            },
          ],
        },
      ],
      takeaway: 'Methodology cards are the blueprint of your study. Connect them so the design reads coherently, and export instruments directly from the workspace.',
    },
    {
      slug: 'compare-with-literature',
      title: 'Compare findings with the literature',
      summary: 'Use grounded literature comparison to see how your findings sit beside your verified sources, and accept only what the passages support.',
      minutes: 7,
      objectives: [
        'Run Compare with literature on selected findings and read the grounded synthesis and limitations',
        'Accept or dismiss passage-anchored comparisons and edit interpretation proposals',
        'Keep interpretations tied to findings and review them later in Research Review',
      ],
      sections: [
        {
          id: 'before-you-start',
          title: 'What it needs before it can compare',
          blocks: [
            {
              type: 'p',
              text: 'Comparison happens between your **findings** and the **accepted library sources** in this project. Before it can help, you need at least one Finding card and at least one source that is included in the project with readable full text. The more verified passages your library has, the more specific the comparison can be.',
            },
            {
              type: 'p',
              text: 'Open it from a Finding’s inspector (**Compare with literature**), from the stage panel when Interpretation is in focus, or from the Research Review when an item suggests it. The drawer lists your findings with checkboxes; select one or more and choose **Compare against literature**.',
            },
            {
              type: 'media',
              id: 'method-interpretation',
              caption: 'The Compare with literature drawer: selected findings at the top, then the synthesis, limitations, passage-grounded comparisons and interpretation proposals.',
              alt: 'Literature comparison drawer showing selected findings, a grounded synthesis paragraph, limitations list and comparison proposals with passage anchors.',
              mock: { kind: 'panel', title: 'Compare with literature', labels: ['Findings · +34 min sleep', 'Grounded synthesis', 'Limitations: single district, self-report', 'Consistent with Riverside 2023 · p. 7', 'Interpretation proposal', 'Accept / Dismiss'] },
            },
          ],
        },
        {
          id: 'reading-output',
          title: 'Reading the comparison',
          blocks: [
            {
              type: 'features',
              items: [
                { name: 'Grounded synthesis', tag: 'Summary', text: 'A short account of how the selected findings relate to the library passages it found. Every claim in the synthesis should correspond to a passage below it — if you cannot find the passage, do not rely on the sentence.' },
                { name: 'Limitations', tag: 'Always shown', text: 'A non-collapsible list of limitations returned with the comparison. Copy the relevant ones into your discussion or a limitations card; do not fold them away.' },
                { name: 'Comparisons', tag: 'Passage-anchored', text: 'Proposed **consistent-with** or **conflicts-with** links between a finding and a library source. Each shows its quoted passage and page anchor. Accept turns it into a connector on the canvas; dismiss discards it.' },
                { name: 'Interpretation proposals', tag: 'Editable', text: 'Proposed Interpretation cards that say what the findings, together with the literature, might mean. Edit the title or notes before accepting, or dismiss them.' },
              ],
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Accept the link, not the wording',
              body: 'Even a well-grounded comparison can overstate. Open the passage anchor and read the source before accepting a conflicts-with link or an interpretation. If the passage only partly supports the comparison, dismiss it and write the nuance yourself.',
            },
            {
              type: 'p',
              text: 'Comparisons are not generated from the open web, and they are not stored as invisible facts. Accepted comparisons appear as connectors between the finding and the source card, with their passage anchor attached, so the map and the Integrity drawer can show them later.',
            },
          ],
        },
        {
          id: 'after-comparison',
          title: 'After the comparison: write the discussion',
          blocks: [
            {
              type: 'p',
              text: 'With accepted comparisons in place, your canvas now shows where your findings agree with the literature and where they clash. Use that structure to write the discussion:',
            },
            {
              type: 'steps',
              items: [
                { title: 'State the finding plainly', body: 'Start with what you found, with its size and scope. Example: “Students slept 34 minutes longer on school nights after the start-time change.”' },
                { title: 'Set it beside the literature', body: 'Use the accepted comparisons: “This is consistent with the Riverside study’s 31-minute gain, though both studies rely on self-report.”' },
                { title: 'Name the limits', body: 'Add a Limitation card for each real constraint — one school, one term, self-reported sleep — and connect it with notes-limitation to the conclusion or interpretation it qualifies.' },
                { title: 'Make an interpretation card', body: 'Accept or write an Interpretation card that rests on findings, not on hope. If it cannot point to a finding, the checks will flag it.' },
              ],
            },
            {
              type: 'try',
              title: 'Compare one finding',
              body: 'Open a project with at least one finding and one included source, run Compare with literature, and accept or dismiss each proposal after reading its passage.',
            },
          ],
        },
      ],
      takeaway: 'Literature comparison is grounded in accepted sources and passages. Accept the links that the quotes support, keep the limitations visible, and let interpretations rest on findings.',
    },
  ],
};
