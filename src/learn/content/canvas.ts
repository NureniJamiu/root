import type { Track } from '../types';

export const canvasTrack: Track = {
  id: 'canvas',
  title: 'The canvas',
  kicker: 'Mapping',
  summary: 'Idea cards, typed connectors, branches, layout and the shortcuts that make the map quick to use.',
  outcome: 'You can build a readable map of an argument and change it without losing work.',
  color: 'framing',
  lessons: [
    {
      slug: 'idea-cards',
      title: 'Idea cards and the four families',
      summary: 'Choose the right kind of card, fill in its fields, and add rich notes and images without turning a card into an essay.',
      minutes: 7,
      objectives: [
        'Pick a card type from the General, Problem framing, Evidence or Methodology family',
        'Edit a card’s title, type-specific fields and Markdown notes',
        'Attach images to a card and understand what the inspector shows for images',
      ],
      sections: [
        {
          id: 'four-families',
          title: 'Four families of card',
          blocks: [
            {
              type: 'p',
              text: 'Every card has a **type**. The type is not decoration: it decides which fields the card shows, which research stage it belongs to, which connectors make sense, and which checks apply. The picker groups types into four families.',
            },
            {
              type: 'features',
              items: [
                { name: 'General', tag: 'Everyday thinking', text: 'Topic, Question, Finding and Conclusion. These are the four quick types you will use most, especially when starting out.' },
                { name: 'Problem framing', tag: 'What you are studying', text: 'Problem statement, Objective, Research question, Hypothesis and Variable. Use these to make the study precise.' },
                { name: 'Evidence', tag: 'Where knowledge comes from', text: 'Source, Theme and Interpretation. Source cards stand for a real source; Theme cards group findings; Interpretation cards say what findings mean.' },
                { name: 'Methodology', tag: 'How you will find out', text: 'Research approach, Research design, Target population, Sample & strategy, Instrument, Instrument item, Data collection procedure, Analysis technique, Validity & trustworthiness, Ethical consideration, Treatment / condition, Randomization scheme and Protocol step.' },
              ],
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Pick the narrowest type that is true',
              body: 'A card called “Research question” is more useful to checks and to you later than a generic Question card, because Root knows it belongs with Problem framing and can compare it with your objectives and method. If you are unsure, start with a General card and change the type later — nothing is lost.',
            },
          ],
        },
        {
          id: 'type-fields',
          title: 'Fields that fit the type',
          blocks: [
            {
              type: 'p',
              text: 'Open the editor by double-clicking a card or using its hover toolbar. Besides the title and type, the editor shows fields that belong to that type. Leaving them blank is fine; filling them in makes checks more specific.',
            },
            {
              type: 'table',
              headers: ['Type', 'Fields you may see'],
              rows: [
                ['Objective', 'General or specific scope'],
                ['Hypothesis', 'Null or alternative form; directional or non-directional'],
                ['Variable', 'Role (independent, dependent, control, moderator, mediator, other), measurement level, and optional levels or categories'],
                ['Research design', 'Design category, such as experimental, quasi-experimental, survey, case study or mixed methods'],
                ['Sample & strategy', 'Sampling strategy and optional target size'],
                ['Instrument / Instrument item', 'Instrument kind; response format, scale points, options and whether an item is required'],
                ['Data collection procedure', 'Mode, such as self-administered, interview, observation or archival'],
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Framing the sleep study',
              body: 'The card “Later start (8:45) raises weekday sleep by at least 30 minutes” is a **Hypothesis** with form Alternative and direction Directional. “School start time” is a **Variable** whose role is Independent; “Weekday sleep duration” is a Variable whose role is Dependent.',
            },
          ],
        },
        {
          id: 'notes-and-images',
          title: 'Notes, images and the card inspector',
          blocks: [
            {
              type: 'p',
              text: 'Below the fields is the notes area. It supports Markdown shortcuts such as `**bold**`, `*italic*` and `- lists`, and the small toolbar inserts formatting for you. Keep the card’s title as the claim or label, and put the detail in notes.',
            },
            {
              type: 'p',
              text: 'Images can be dropped or pasted into the notes area, or added with the file picker. Each image can be removed with its own control; Root asks before removing one. The inspector lists the images on the selected card, shows captions and any text read from the image. If AI is configured, **Describe images** captions them and reads the text inside them, which is useful for screenshots, diagrams and scanned tables.',
            },
            {
              type: 'media',
              id: 'canvas-card-editor',
              caption: 'The card editor: title and card type at the top, type-specific fields, Markdown notes and images underneath.',
              alt: 'Idea card editor showing a hypothesis card with its type field, notes in Markdown and two attached images.',
              mock: { kind: 'card', title: 'Edit idea', labels: ['Hypothesis · Directional / Alternative', 'Later start (8:45) adds 30 min weekday sleep', '**Notes:** compare with Riverside District study', 'Images · 2 attached'] },
            },
            {
              type: 'try',
              title: 'Turn a generic card into a typed one',
              body: 'Open a card you already have and change its type to the narrowest one that fits. Fill in one type-specific field if it applies.',
            },
          ],
        },
      ],
      takeaway: 'Card types carry meaning for fields, stages and checks. Write one idea per card, and use notes for the detail.',
    },
    {
      slug: 'connectors',
      title: 'Connectors that say what they mean',
      summary: 'Connect cards with typed relations, read them in the right direction, and fix or remove links without losing cards.',
      minutes: 7,
      objectives: [
        'Draw a connector between cards and choose a relation that fits',
        'Read a connector from its source, including reverse labels and visual warnings',
        'Select, reconnect, re-label, delete or auto-route a connector',
      ],
      sections: [
        {
          id: 'drawing',
          title: 'Draw a connector',
          blocks: [
            {
              type: 'steps',
              items: [
                { title: 'Hover the source card', body: 'Connection dots appear on all four sides. They stay hidden until you hover or select a card.' },
                { title: 'Drag from a dot to another card', body: 'Drop on the target card. The side you drop on lights up while you drag.' },
                { title: 'Choose the relation in the inspector', body: 'The new connector is selected. The inspector opens on **Relation**; choose the wording that is true, or leave the default related-to if you are still thinking.' },
              ],
            },
            {
              type: 'p',
              text: 'A card can have as many connectors as you need. Connector labels are read **from the card the connector leaves** — the source. The same relation is shown with its reverse wording when you look at the target.',
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Read the arrow as a sentence',
              body: 'Finding “Students slept 34 minutes longer” → **supports** → Conclusion “A later start is likely to help”. Read backwards, it becomes “supported by”. If the sentence does not read true, change the relation or swap the direction.',
            },
          ],
        },
        {
          id: 'relation-vocabulary',
          title: 'A small vocabulary of relations',
          blocks: [
            {
              type: 'p',
              text: 'Use relations to say something more precise than “related”. The common ones fall into a few groups:',
            },
            {
              type: 'table',
              headers: ['Purpose', 'Relations'],
              rows: [
                ['Framing', 'addresses, refines, involves'],
                ['Evidence', 'supports, contradicts, extracted-from, notes-limitation, consistent-with, conflicts-with, derived-from'],
                ['Methodology', 'uses-design, samples, uses-sample, collects-with, contains-item, measures, analyzes-with, safeguards, assigns, applies-treatment, precedes'],
                ['Loose connection', 'related-to'],
              ],
            },
            {
              type: 'p',
              text: 'A connector to a **Question** is drawn dashed. A relation that does not fit the cards it joins is drawn dotted with a warning mark on its label; the inspector explains why. That does not delete the link — it asks you to check whether you meant it.',
            },
            {
              type: 'media',
              id: 'canvas-connectors',
              caption: 'A small branch with typed connectors: a finding supports a conclusion, a source is extracted-from, and a question receives a dashed connector.',
              alt: 'Canvas branch showing idea cards joined by labelled connectors, including supports, extracted-from and a dashed line to a question.',
              mock: { kind: 'canvas', title: 'Root · Canvas', labels: ['Source · Riverside study', 'Finding · +34 min sleep', 'Conclusion · Later start helps', 'Question · Do grades improve?'] },
            },
          ],
        },
        {
          id: 'editing-connectors',
          title: 'Select, reconnect, remove',
          blocks: [
            {
              type: 'p',
              text: 'Click a connector to select it. The inspector lets you change its relation, attach a passage anchor, switch auto-routing on or off, or remove it. Removing a connector never deletes the two cards.',
            },
            {
              type: 'list',
              items: [
                'Press `Delete` or use the ✕ control on a selected connector to remove it. Root asks you to confirm before removing a connection.',
                'Drag either end of a connector to re-attach it to another card.',
                'Double-click a connector to let it follow the facing sides of its cards again.',
                'Use the inspector’s auto-route control when a line takes a long detour.',
              ],
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Two ways to fix a wrong direction',
              body: 'If “Finding supports Conclusion” has been drawn backwards, first try re-attaching or deleting and redrawing. If the relation itself is wrong, change the relation rather than leaving a dotted warning in place.',
            },
          ],
        },
      ],
      takeaway: 'A connector is a sentence read from its source. Name the relation, check the direction, and treat dotted warnings as questions rather than errors.',
    },
    {
      slug: 'arrange-and-focus',
      title: 'Branches, layout and focus',
      summary: 'Use the hover toolbar, collapse and reveal, walkthrough, zoom and fit controls to keep a growing canvas readable.',
      minutes: 6,
      objectives: [
        'Use the hover toolbar to add a child, edit, cycle type, collapse or reveal connected ideas',
        'Control the viewport with pan, zoom, fit, center and tidy-up layout',
        'Run a walkthrough that reveals one idea at a time and dim cards by type or stage',
      ],
      sections: [
        {
          id: 'hover-toolbar',
          title: 'The hover toolbar',
          blocks: [
            {
              type: 'p',
              text: 'Hover a card (or focus it from the keyboard) and a small row of actions appears above its top-right corner:',
            },
            {
              type: 'features',
              items: [
                { name: 'Add child', tag: '＋', text: 'Creates a new idea already connected from this card and opens its editor.' },
                { name: 'Edit', tag: '✎', text: 'Opens the full card editor with fields, notes and images.' },
                { name: 'Change type', tag: '↻', text: 'Cycles through the types of the card’s family so you can reclassify quickly.' },
                { name: 'Collapse / expand', tag: '− / +', text: 'Hides or shows every connected idea in one action. Collapsed branches are remembered and drawn with a count.' },
                { name: 'Reveal arrow', tag: '⌄', text: 'Opens a list of connected ideas so you can show or hide them one at a time, in any order.' },
                { name: 'Ask AI', tag: '✦', text: 'When AI is configured, suggests connected ideas as dashed cards you can keep or leave out.' },
                { name: 'Delete', tag: '🗑', text: 'Opens the delete prompt. If other ideas hang only from this card, Root warns you before removing the branch.' },
              ],
            },
          ],
        },
        {
          id: 'viewport',
          title: 'Moving around without losing the plot',
          blocks: [
            {
              type: 'p',
              text: 'By default you drag cards and select them. To move the canvas instead, hold `Space` and drag, or switch the bottom toolbar to **Pan mode**. Scroll to zoom. The toolbar at the bottom centre of the canvas also has:',
            },
            {
              type: 'list',
              items: [
                '**Zoom out / zoom in** and the current zoom percentage — click the percentage to reset to 100%.',
                '**Fit all ideas in view** to frame the whole map.',
                '**Center on the selected idea** to bring the selection back into the middle.',
                '**Tidy up layout** to arrange the canvas automatically.',
                '**All / Selected** scope controls plus **Collapse**, **Expand** and **Walkthrough**.',
              ],
            },
            {
              type: 'media',
              id: 'canvas-viewport',
              caption: 'The bottom-centre canvas toolbar: select and pan modes, zoom controls, fit, center, tidy up, and branch controls.',
              alt: 'Canvas bottom toolbar with select and pan modes, zoom percentage, fit view, center on selection, tidy up layout, and collapse and walkthrough buttons.',
              mock: { kind: 'canvas', title: 'Canvas controls', labels: ['Select / Pan', 'Zoom 100%', 'Fit all', 'Tidy up', 'Collapse All', 'Walkthrough'] },
            },
          ],
        },
        {
          id: 'reveal-and-walkthrough',
          title: 'Collapse, reveal and walk through',
          blocks: [
            {
              type: 'p',
              text: 'Collapsing is how a large map stays readable. Use the scope control to collapse **All** ideas or only the **Selected** ones. To open a branch gradually, use the reveal arrow on a hovered card and toggle individual children on or off.',
            },
            {
              type: 'p',
              text: '**Walkthrough** turns the canvas into a presentation. Choose All or Selected ideas, then use the bar above the toolbar to move backwards and forwards, reveal the next idea, reveal everything left, or end with `Esc`. If speaker notes exist, the bar shows the note for the idea just revealed. Use arrow keys to step through.',
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'A ten-minute supervision meeting',
              body: 'Collapse the Literature branch, select Methodology, and start a walkthrough on Selected. You reveal one design card at a time, from question to sample to ethics, with the rest of the canvas dimmed but not deleted.',
            },
          ],
        },
        {
          id: 'dimming',
          title: 'Dim by type or stage',
          blocks: [
            {
              type: 'p',
              text: 'From **More tools → Highlight by type**, pick a card type to dim everything else. The stage panel does the same for a research stage. Dimming is a reading aid only: cards stay where they are, and nothing is hidden from checks, writing or export.',
            },
            {
              type: 'try',
              title: 'Make one branch presentable',
              body: 'Add two child cards to a card you already have, collapse the branch, then reopen it with the reveal arrow. Finish by running a short walkthrough on that branch.',
            },
          ],
        },
      ],
      takeaway: 'Collapse what is settled, reveal what you are explaining, and use fit, tidy up and dimming so the map stays readable as it grows.',
    },
    {
      slug: 'shortcuts-and-recovery',
      title: 'Selection, shortcuts and recovery',
      summary: 'Move faster with the keyboard, select several cards at once, and know what undo, delete and the trash can bring back.',
      minutes: 5,
      objectives: [
        'Use the canvas keyboard shortcuts for panning, adding, deleting, undo and views',
        'Select several cards and understand what branch deletion does',
        'Know what can be undone, what goes to trash, and what is permanent',
      ],
      sections: [
        {
          id: 'shortcuts',
          title: 'The shortcuts worth learning first',
          blocks: [
            {
              type: 'shortcuts',
              items: [
                { keys: ['Space', 'Drag'], label: 'Pan the canvas' },
                { keys: ['Scroll'], label: 'Zoom in and out' },
                { keys: ['Double-click'], label: 'Add an idea where you clicked' },
                { keys: ['N'], label: 'Add an idea in the middle of the view' },
                { keys: ['Shift', 'Drag'], label: 'Snap a dragged idea to the grid' },
                { keys: ['Del'], label: 'Delete the selected idea or connector' },
                { keys: ['Esc'], label: 'Clear the selection (or end a walkthrough)' },
                { keys: ['Ctrl/⌘', 'Z'], label: 'Undo the last change' },
                { keys: ['Ctrl/⌘', 'Shift', 'Z'], label: 'Redo' },
                { keys: ['Alt', '1 2 3 4'], label: 'Canvas, Split, Write or Evidence Library' },
              ],
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Shortcuts pause while you type',
              body: 'Single-key shortcuts such as N, Delete and the walkthrough arrows do nothing while you are typing in a text field, the card editor or the document. You can use them safely while a panel is open.',
            },
          ],
        },
        {
          id: 'selection-delete',
          title: 'Selecting several cards and deleting safely',
          blocks: [
            {
              type: 'p',
              text: 'Select several cards by holding `Ctrl` or `⌘` while clicking, or by dragging a selection box on empty canvas. The branch controls then act on **Selected** instead of **All**, which is handy for collapsing or walking through a subset.',
            },
            {
              type: 'p',
              text: 'When you delete a card with no other ideas hanging from it, Root removes it without a modal. If other ideas hang only from the card, Root opens a delete prompt first and explains what will go with it. Deleting a connector asks for confirmation and leaves both cards in place.',
            },
            {
              type: 'media',
              id: 'canvas-delete-prompt',
              caption: 'The delete prompt appears when a branch hangs from the card, naming what else would be removed.',
              alt: 'Delete confirmation dialog warning that connected ideas depend on the card being deleted.',
              mock: { kind: 'modal', title: 'Delete this idea?', labels: ['2 connected ideas also depend on it', 'Cancel', 'Delete idea and branch'] },
            },
          ],
        },
        {
          id: 'recovery',
          title: 'What can be recovered',
          blocks: [
            {
              type: 'features',
              items: [
                { name: 'Undo and redo', tag: 'Immediate', text: 'Undo covers canvas changes such as adding, moving, editing, connecting and deleting cards. Use Ctrl/⌘+Z and Ctrl/⌘+Shift+Z.' },
                { name: 'History', tag: 'Project snapshots', text: 'The owner can open History from the header menu to see who changed what and restore an earlier snapshot of the project. Details are in the history lesson.' },
                { name: 'Trash', tag: 'Deleted projects', text: 'Deleting a whole project moves it to Trash for 30 days by default. Restore it from the rail while it is there; delete forever to purge it immediately.' },
                { name: 'Permanent actions', tag: 'Careful', text: 'Deleting a library entry, erasing an account and deleting a project forever are permanent. Root asks for confirmation before each.' },
              ],
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Undo is not a backup',
              body: 'Undo is for the last few edits in this session. Before a big restructure, export the project as a ZIP or JSON from the header menu so you have your own copy.',
            },
            {
              type: 'try',
              title: 'Practise the two-second moves',
              body: 'Double-click empty canvas to add a card, press N to add another, connect them, then undo the connection and redo it. Press Esc to clear the selection.',
            },
          ],
        },
      ],
      takeaway: 'Learn N, Space-drag, Alt+1–4 and undo first. Branch deletion warns you, connectors leave cards alone, and project deletion has a 30-day safety net.',
    },
  ],
};
