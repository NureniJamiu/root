import type { Track } from '../types';

export const foundationsTrack: Track = {
  id: 'foundations',
  title: 'Start here',
  kicker: 'Foundations',
  summary: 'The research loop, your first project and a tour of the workspace.',
  outcome: 'You can open Root, start a project from a real question and find every part of the workbench.',
  color: 'topic',
  lessons: [
    {
      slug: 'how-root-works',
      title: 'How Root thinks about research',
      summary: 'Why the canvas and the document sit side by side, and how the eight research stages fit together.',
      minutes: 5,
      objectives: [
        'Explain the difference between the canvas, the writing editor and the Evidence Library',
        'Name the eight research stages and see why they are not a straight line',
        'Describe how checks, review and integrity connect claims back to sources',
      ],
      sections: [
        {
          id: 'the-loop',
          title: 'Research is a loop, not a list',
          blocks: [
            {
              type: 'p',
              text: "Most research tools assume you already know what you think. You read, highlight, make notes, and then open a blank document and try to remember how the notes related to each other. Root makes the relationship visible from the start: ideas live on a **canvas**, connected by the way they actually relate, and the **document** is written beside them.",
            },
            {
              type: 'p',
              text: "That matters because research loops. A new source can challenge a conclusion, a method can make you reword your question, or a finding can send you back to the literature. On a canvas, the change has a place to go. And because every card can carry a source and a passage, you can always trace a claim back to where it came from.",
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'The one-sentence version',
              body: 'Map what you know, connect it honestly, bring in real sources, then write from that map without losing the links.',
            },
          ],
        },
        {
          id: 'three-surfaces',
          title: 'Three surfaces, one project',
          blocks: [
            {
              type: 'p',
              text: 'Almost everything you do in Root happens in one of three places. You can move between them all day without losing your place.',
            },
            {
              type: 'features',
              items: [
                {
                  name: 'Canvas',
                  tag: 'Map',
                  text: 'Idea cards, typed connectors, branches and stages. This is where you think, group, question and change your mind.',
                },
                {
                  name: 'Writing',
                  tag: 'Write',
                  text: 'Documents next to the canvas. Cite ideas with @, drag cards in, draft from a branch, and export to Word, PDF, Markdown or BibTeX.',
                },
                {
                  name: 'Evidence Library',
                  tag: 'Sources',
                  text: 'Your personal library of papers, reports and web sources, shared across projects. Read, extract passages and include the sources that belong in a project.',
                },
              ],
            },
            {
              type: 'media',
              id: 'how-root-workbench',
              caption: 'The workbench in split view: the canvas on the left, the document on the right, and the project rail on the far left.',
              alt: 'Root workbench with the project sidebar, a canvas of connected idea cards, and a document editor side by side.',
              mock: {
                kind: 'split',
                title: 'Root · Workbench',
                labels: ['Topic: Later school start times', 'Finding: 34 minutes more sleep', 'Research question', 'Draft: Does a later start help?'],
              },
            },
          ],
        },
        {
          id: 'eight-stages',
          title: 'The eight research stages',
          blocks: [
            {
              type: 'p',
              text: 'Root names the stages of a research project so the workspace can help you see where you are. They are views over your work, not a locked sequence. A project can be active in several at once, and moving backwards is normal.',
            },
            {
              type: 'table',
              headers: ['#', 'Stage', 'What usually lives here'],
              rows: [
                ['1', 'Topic discovery & selection', 'Topic cards and early questions'],
                ['2', 'Problem identification', 'Problem statement, objectives, hypothesis, variables'],
                ['3', 'Literature discovery & review', 'Sources, themes, findings, contradictions'],
                ['4', 'Theoretical & conceptual framework', 'Key concepts and how they relate'],
                ['5', 'Research methodology', 'Approach, design, sample, instrument, procedure, ethics'],
                ['6', 'Data collection & analysis', 'Findings and analysis notes as your data comes in'],
                ['7', 'Interpretation & discussion', 'Interpretations, limitations, comparisons with literature'],
                ['8', 'Research documentation & presentation', 'Drafts, chapters, checks and final export'],
              ],
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Where am I?',
              body: 'The stage list in the workspace marks stages that have cards and flags the ones that still have issues. Use it as a map, not a to-do list that must be completed in order.',
            },
          ],
        },
        {
          id: 'optional-help',
          title: 'Checks and AI are optional, not the point',
          blocks: [
            {
              type: 'p',
              text: "Root can run deterministic checks, compare findings with your library, and offer AI suggestions. They are there to point at something specific — a missing citation, an unsupported conclusion, a method that does not fit your question. You stay the researcher: suggestions are accepted, edited or dismissed by you.",
            },
            {
              type: 'p',
              text: 'The **Integrity** drawer shows where each card came from, what AI contributed, and which limitations apply. It deliberately does not give a plagiarism score or guess who wrote something. It traces, it does not detect.',
            },
            {
              type: 'try',
              title: 'See the workbench for yourself',
              body: 'You do not need a finished question to open Root. Start with something you are curious about and look around.',
              action: { label: 'Open your canvas', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'The canvas holds the thinking, the document holds the writing, and the library holds the sources. The eight stages help you find your place in the loop.',
    },
    {
      slug: 'account-and-first-project',
      title: 'Create an account and start your first project',
      summary: 'Sign up, open the dashboard, answer the short intake and put your first real idea on the canvas.',
      minutes: 7,
      objectives: [
        'Create a Root account, sign in, and reset a forgotten password',
        'Start a project from the dashboard and answer or skip the intake',
        'Rename a project, recognise the save indicator, and add a first idea',
      ],
      sections: [
        {
          id: 'account',
          title: 'Create your account and sign in',
          blocks: [
            {
              type: 'steps',
              items: [
                { title: 'Open the sign-up page', body: 'Choose **Start free** at the top of any public page, or go directly to `/auth/register`.' },
                { title: 'Enter your name, email and a password', body: 'Your name is how you appear on comments and shared projects. You can change it later in your profile.' },
                { title: 'You land on your dashboard', body: 'The dashboard lists your projects and is the place you return to when you sign in.' },
              ],
            },
            {
              type: 'p',
              text: 'If you forget your password, use **Forgot password?** on the sign-in page. Root emails a reset link when email is configured; in local development the link is printed in the API server log instead. Signing in with an invitation link is covered in the collaboration lesson.',
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Use an email you check',
              body: 'Invitations are sent to an email address and only work when you sign in with that same address. Password resets depend on the same email.',
            },
            {
              type: 'media',
              id: 'found-sign-up',
              caption: 'The registration page: name, email and password, with a link across to sign in if you already have an account.',
              alt: 'Root account registration form with name, email and password fields.',
              mock: { kind: 'card', title: 'Create your account', labels: ['Your name', 'Email address', 'Password', 'Create account'] },
            },
          ],
        },
        {
          id: 'new-project',
          title: 'Start a project and answer the intake',
          blocks: [
            {
              type: 'p',
              text: 'A **project** is one research workspace: a canvas, its documents, its comments and its history. Choose **New Project** and give it a working title. You can rename it at any time by clicking the title in the workbench header.',
            },
            {
              type: 'p',
              text: 'The first time you open a project, Root asks where you are with your research. Pick the closest answer:',
            },
            {
              type: 'list',
              items: [
                '**I don’t have a topic yet** — you are still exploring. Root focuses the Topic stage and leaves the canvas empty.',
                '**I have a topic** — enter the topic in your own words; Root adds it to the canvas as a Topic card and focuses the Problem stage.',
                '**My topic is approved and I’ve drafted objectives** — paste your aim, objectives, research questions or hypotheses. With AI available, Root suggests cards from the text, and nothing is added until you choose which to keep; the stage focuses on Framing.',
                '**I’ve collected data** — nothing is seeded automatically; Root focuses the Data & Analysis stage.',
                '**I’m writing up** — nothing is seeded automatically; Root focuses the Documentation stage.',
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Running example',
              body: 'Throughout the academy we follow one project: **Does moving a school start time from 7:45 to 8:45 improve sleep and grades in 15–16-year-olds?** Choose “I have a topic” and type “Later school start times and adolescent sleep” if you want to follow along. All names and numbers in the example are illustrative.',
            },
            {
              type: 'media',
              id: 'found-intake',
              caption: 'The intake dialog asks where you are with your research. Choosing a topic asks one follow-up; you can also start with a blank canvas.',
              alt: 'Intake dialog asking where the researcher is with the project, with choices for topic, objectives, data and writing up.',
              mock: { kind: 'modal', title: 'Where are you with this research?', labels: ['I don’t have a topic yet', 'I have a topic', 'My topic is approved and I’ve drafted objectives', 'I’ve collected data', 'I’m writing up'] },
            },
          ],
        },
        {
          id: 'first-idea',
          title: 'Add your first idea and see it save',
          blocks: [
            {
              type: 'p',
              text: 'Click **+ Add Idea** in the header, press `N`, or double-click an empty part of the canvas. Give the card a short, specific title and press Save. Try to write one idea per card — “Later start times may add 30 minutes of weekday sleep” is easier to connect than a paragraph covering sleep, grades and attendance at once.',
            },
            {
              type: 'p',
              text: 'Beside the project title, the save indicator tells you whether your latest change is saved. Root saves to your account as you work, so there is no separate Save button for the canvas.',
            },
            {
              type: 'try',
              title: 'Your turn: one question, one card',
              body: 'Create a project, answer or skip the intake, and add one card that captures the question you actually care about. You will connect it to more ideas in the next lesson.',
            },
          ],
        },
      ],
      takeaway: 'A project starts with a title, a short intake and one honest card. The intake is a convenience, not a commitment — you can rerun it later.',
    },
    {
      slug: 'workspace-tour',
      title: 'A tour of the workspace',
      summary: 'Find the rail, header, views, inspector, stages and checks — and know what each one is for.',
      minutes: 6,
      objectives: [
        'Move between Canvas, Split and Write views, and open the Evidence Library',
        'Use the project rail to switch projects and open Methodology, Checks and Review',
        'Use the header menu for history, export, integrity, reader and type highlighting',
      ],
      sections: [
        {
          id: 'rail',
          title: 'The left rail: projects and tools',
          blocks: [
            {
              type: 'p',
              text: 'The rail is your home base. At the top, the project switcher lists the projects you own and the ones shared with you. Under **Workspace** you find Canvas, Evidence Library, Writing (with the current project’s documents nested underneath), Data & Analysis (currently marked **Soon**) and Methodology. Under **Extensions** are **Checks** and **Review**.',
            },
            {
              type: 'media',
              id: 'found-sidebar',
              caption: 'The project rail: project switcher at the top, workspace and extension links in the middle, and Help & guide, Settings and your profile at the bottom.',
              alt: 'Root sidebar showing project switcher, workspace links, extensions, trash, and help and settings buttons.',
              mock: { kind: 'panel', title: 'Project rail', labels: ['Canvas · Research Map', 'Evidence Library · Sources & evidence', 'Writing · Drafts & notes', 'Methodology · Design & instruments', 'Checks · Issues & consistency', 'Review · Research readiness'] },
            },
            {
              type: 'p',
              text: 'At the bottom, **Help & guide** opens a quick reference of canvas tips and keyboard shortcuts. **Settings** opens your account settings, and your name opens the profile menu where you can edit your profile or sign out.',
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'Trash appears only when it has something in it',
              body: 'Deleted projects spend 30 days in Trash before they are permanently removed. While the Trash section is visible, you can restore a project or delete it forever.',
            },
          ],
        },
        {
          id: 'header',
          title: 'The header: views, actions and more tools',
          blocks: [
            {
              type: 'p',
              text: 'The header changes with your project. From left to right you have the sidebar toggle, the project title, the save indicator, and the view switcher:',
            },
            {
              type: 'shortcuts',
              items: [
                { keys: ['Alt', '1'], label: 'Canvas only' },
                { keys: ['Alt', '2'], label: 'Split: canvas beside the open document' },
                { keys: ['Alt', '3'], label: 'Write: document only' },
                { keys: ['Alt', '4'], label: 'Evidence Library' },
              ],
            },
            {
              type: 'p',
              text: 'To the right sit the **AI** button (when AI is configured), **Share**, **+ Add Idea**, and the inspector toggle. The **More tools** menu holds history, project export, Integrity, the source reader, and “Highlight by type”, which dims every card except the type you choose.',
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'Shared projects look a little different',
              body: 'If someone has shared a project with you, the title is fixed, there is no Add Idea button, and editing controls are hidden according to your role. The Evidence Library is not available inside a shared project.',
            },
          ],
        },
        {
          id: 'panels',
          title: 'Panels around the canvas',
          blocks: [
            {
              type: 'features',
              items: [
                { name: 'Research stages', tag: 'Stages', text: 'Lists the eight stages, shows which ones have cards and which have issues, and offers next steps for the stage in focus.' },
                { name: 'Inspector', tag: 'Card details', text: 'The right-hand panel that edits the selected card or connector, shows what documents cite it, and offers research and drafting actions.' },
                { name: 'Checks', tag: 'Deterministic', text: 'Issues the rule engine can prove from your graph: unsupported conclusions, missing sources, contradictions and more.' },
                { name: 'Review', tag: 'Readiness', text: 'The Research Review drawer: what is missing or broken, what is worth strengthening, and what only you can decide.' },
                { name: 'AI panel', tag: 'Assistant', text: 'Ask your project, run a gap check, accept tidy suggestions, or write speaker notes for a walkthrough.' },
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Finding the stage panel',
              body: 'In the running example the stages panel shows **Literature** and **Methodology** as active once you add sources and design cards. Clicking Methodology dims the cards outside that stage so you can check the design without losing the rest of the canvas.',
            },
          ],
        },
        {
          id: 'data-analysis',
          title: 'Data & Analysis is marked Soon',
          blocks: [
            {
              type: 'p',
              text: 'The **Data & Analysis** entry in the rail is visible but disabled. Root does not yet run statistical tests or manage datasets. For now, use findings cards, notes, images and your Evidence Library to record what you collected and what you found, and do the calculations in the tool your course or supervisor expects.',
            },
            {
              type: 'try',
              title: 'Take the tour',
              body: 'Open a project and try each view: press Alt+2 for Split, Alt+1 for Canvas, then open the header menu to see History, Export and Integrity.',
              action: { label: 'Go to your dashboard', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'The rail navigates the project, the header changes the view, and the inspector and drawers work on whatever is selected.',
    },
    {
      slug: 'stages-and-next-steps',
      title: 'Stages, focus and next steps',
      summary: 'Use the eight stages to see what your project already covers and what to do next — without turning research into a checklist.',
      minutes: 5,
      objectives: [
        'Read stage state from the stage list and focus on one stage without hiding anything',
        'Use Next steps to see rule issues and the cards a stage usually starts with',
        'Rerun the intake when your research focus changes',
      ],
      sections: [
        {
          id: 'reading-stages',
          title: 'Reading the stage list',
          blocks: [
            {
              type: 'p',
              text: 'Stage state is derived from your cards and library, never hand-set. A filled dot means the stage has cards; a red number means there are open checks that belong to that stage. Clicking a stage **focuses** it: cards outside the stage dim, but nothing is hidden or moved.',
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'A half-finished methodology stage',
              body: 'You have a Research design and Sample card, but no Ethics card yet. The Methodology stage is active, not complete. When a check flags that your instrument has no matching item, the issue count appears beside Methodology so you can jump straight to it.',
            },
            {
              type: 'media',
              id: 'found-stages',
              caption: 'The Research stages panel with a stage in focus and Next steps beneath it.',
              alt: 'Research stages panel listing eight stages with issue counts and a next steps section suggesting cards to add.',
              mock: { kind: 'panel', title: 'Research stages', labels: ['1 Topic discovery', '2 Problem identification', '3 Literature review', '4 Framework', '5 Methodology · 1 issue', '6 Data collection', '7 Interpretation', '8 Documentation'] },
            },
          ],
        },
        {
          id: 'next-steps',
          title: 'Next steps',
          blocks: [
            {
              type: 'p',
              text: 'Under the stage list, **Next steps** is built only from your graph. It never guesses. Rule issues come first — each one points at the card that needs attention. After that come the cards a stage usually starts with that the project does not have yet.',
            },
            {
              type: 'list',
              items: [
                'A next step can select a card, add a card, open a methodology prompt, start a literature comparison, or open the document start page.',
                'At most five steps are shown at once, so the list stays a nudge rather than a backlog.',
                'When nothing needs attention, it says so plainly.',
              ],
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'The list is not a syllabus',
              body: 'If a suggested card type does not fit your study — for example a Hypothesis in an exploratory qualitative project — ignore it. The suggestion is based on the stage, not on a judgement about your design.',
            },
          ],
        },
        {
          id: 'rerun-intake',
          title: 'Rerun the intake when the project changes',
          blocks: [
            {
              type: 'p',
              text: 'Projects rarely stay where they start. When a project is in focus in the rail, use the intake control to answer “Where are you with this research?” again. You can also reach it from the stages panel. Rerunning the intake adds the starting cards you ask for; it does not erase your canvas.',
            },
            {
              type: 'p',
              text: 'If your question has shifted, add a new Research question card and connect it with **refines** or **addresses** to the old one instead of deleting the history. The Research Review later shows whether your objectives, method and conclusions all follow the newer question.',
            },
            {
              type: 'try',
              title: 'Find your next step',
              body: 'Open your project, pick the stage you are actually working in, and read the next steps. Do one of them before touching anything else.',
              action: { label: 'Open a project', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'Stages show where your cards sit; focus dims without hiding; next steps point at one useful move built from your own graph.',
    },
  ],
};
