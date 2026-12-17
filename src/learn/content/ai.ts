import type { Track } from '../types';

export const aiTrack: Track = {
  id: 'ai',
  title: 'AI assistance',
  kicker: 'AI',
  summary: 'Choose a model, control your keys and see where AI helps: mapping, asking, checking, drafting and extracting — always as suggestions you decide on.',
  outcome: 'You can use AI where it saves time, keep it off where it does not, and account for every AI contribution.',
  color: 'conclusion',
  lessons: [
    {
      slug: 'ai-setup-and-plans',
      title: 'Set up AI, choose a model and know what is sent',
      summary: 'Understand providers and plans, add your own API key safely, pick a model and read your monthly usage.',
      minutes: 7,
      objectives: [
        'Tell whether AI is configured and open AI settings',
        'Understand the Free and Pro plans, monthly actions and what own API keys change',
        'Explain what Root sends to a provider and what it stores',
      ],
      sections: [
        {
          id: 'is-ai-on',
          title: 'Is AI configured?',
          blocks: [
            {
              type: 'p',
              text: 'AI is optional. Root works fully without it: canvas, library, writing, checks, review and export all work. If no AI provider is configured on the server, the **AI** button explains that it is not set up and offers **Set up AI**, which takes you to Settings.',
            },
            {
              type: 'p',
              text: 'When AI is available, the **AI** button sits in the workbench header beside Share. A small sparkle also appears on a hovered card for suggesting connected ideas.',
            },
            {
              type: 'media',
              id: 'ai-menu',
              caption: 'The AI menu when AI is available: map a topic, open Ask, Gap check or Tidy, see your monthly allowance and open AI settings.',
              alt: 'AI menu with a field to map a topic, links to Ask your project, Gap check and Tidy suggestions, and a monthly usage meter.',
              mock: { kind: 'modal', title: 'AI', labels: ['Map a topic', 'Ask your project', 'Gap check', 'Tidy suggestions', '12 of 30 actions used · resets next month'] },
            },
          ],
        },
        {
          id: 'plans',
          title: 'Free, Pro and your own keys',
          blocks: [
            {
              type: 'p',
              text: 'Root’s AI runs either on keys configured by the site or on an API key you add yourself. Usage on Root’s keys counts against a monthly allowance; calls on your own key do not count.',
            },
            {
              type: 'table',
              headers: ['', 'Free', 'Pro'],
              rows: [
                ['Monthly AI actions (Root keys)', '30', '1,000'],
                ['Mapping, expanding, rewriting, asking, Tidy, extracting evidence, methodology and literature comparison, walkthrough script, describing images', 'Included', 'Included'],
                ['Drafting with AI, Gap check, research a question, Discover papers, AI checks', '—', 'Included'],
                ['Premium models on Root’s keys', '—', 'Included'],
              ],
            },
            {
              type: 'p',
              text: 'If a feature is not in your plan, Root shows an upgrade note rather than hiding the button. Adding your own Anthropic, Google or OpenRouter key unlocks premium models on any plan; own-key calls skip the allowance. OpenRouter includes free models marked “:free”.',
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Free tiers may train on your prompts',
              body: 'Model providers’ free tiers can use what you send to improve their models. For sensitive or unpublished research, use a paid key or check your institution’s policy before sending anything.',
            },
          ],
        },
        {
          id: 'settings',
          title: 'AI settings: model, keys and usage',
          blocks: [
            {
              type: 'p',
              text: 'Open **Settings → AI & Models** (or **AI settings** in the AI menu). The panel has four parts:',
            },
            {
              type: 'features',
              items: [
                { name: 'This month', tag: 'Usage', text: 'The allowance meter: how many actions you have used, your plan and the reset date. If suggestions were offered and kept, acceptance rates for each feature appear here too.' },
                { name: 'Model', tag: 'Choice', text: 'Automatic uses a fast model for suggestions and a stronger one for drafts. Or pick a specific available model. Locked models say why: Pro plan or your own key, or a missing API key.' },
                { name: 'Your API keys', tag: 'Encrypted', text: 'Paste a Google AI Studio key, Anthropic key or OpenRouter key. Keys are encrypted on the server and never shown again. Remove a key at any time.' },
                { name: 'Connection', tag: 'Test', text: 'Test the connection to confirm the configured provider and model respond before you rely on them.' },
              ],
            },
            {
              type: 'media',
              id: 'ai-settings',
              caption: 'AI settings in the Settings page: usage meter, model list with availability badges, own API key fields and connection test.',
              alt: 'AI settings panel showing monthly usage, an Automatic model choice, locked premium models and fields for personal API keys.',
              mock: { kind: 'panel', title: 'AI & Models', labels: ['This month · 12 of 30', 'Model · Automatic', 'Claude · Pro plan or your own key', 'Your API keys · Google / Anthropic / OpenRouter', 'Connection · Test'] },
            },
          ],
        },
        {
          id: 'what-is-sent',
          title: 'What the AI sees',
          blocks: [
            {
              type: 'p',
              text: 'Nothing is sent until you ask for an AI action. What goes out depends on what you ask for:',
            },
            {
              type: 'list',
              items: [
                'Mapping a topic or expanding an idea sends the topic or the card you are working on, plus nearby cards needed for context.',
                'Rewriting or drafting sends the selected text, or the branch you asked to write up.',
                'Asking your project sends the question and the passages that match it from your own sources.',
                'Researching a question sends the question to the configured search providers; results come back as candidates you choose from.',
                'Extracting evidence, comparing with literature and proposing a methodology send the relevant text and library passages for that feature.',
              ],
            },
            {
              type: 'p',
              text: 'Root stores a usage row for each call — feature, provider, model and time — so allowances work. It does not store the prompt or the answer. With your own key, the request goes straight to that provider, and Root never sees the key in the clear. The detailed version lives on the public privacy page.',
            },
            {
              type: 'try',
              title: 'Check your AI settings',
              body: 'Open Settings → AI & Models and look at your usage and available models. If you already have a key from a provider, add it and run the connection test.',
              action: { label: 'Open AI settings', to: '/settings?tab=ai' },
            },
          ],
        },
      ],
      takeaway: 'AI is off until configured. Plans differ in monthly actions and which features are included; your own key goes straight to the provider and is never shown again.',
    },
    {
      slug: 'ai-map-and-expand',
      title: 'Map a topic and expand an idea',
      summary: 'Turn a rough topic into a tree of suggested cards, or ask for connected ideas from one card, then keep only what earns its place.',
      minutes: 7,
      objectives: [
        'Use AI to map a topic into a starting tree and control what gets added',
        'Use the sparkle on a hovered card to suggest connected ideas',
        'Review ghost cards, leave weak ideas out, and keep provenance clean',
      ],
      sections: [
        {
          id: 'map-topic',
          title: 'Map a topic',
          blocks: [
            {
              type: 'p',
              text: 'Open the **AI** menu in the header, type a topic in your own words into **Map a topic** and choose **Map it**. For example: “How later school start times affect adolescent sleep and grades”. On a new project, the start-from-a-topic card in the canvas does the same thing.',
            },
            {
              type: 'p',
              text: 'Root suggests a starting tree of idea cards: a central topic, questions, possible findings, variables or method cards depending on what you asked. The suggestions appear as **dashed ghost cards** on the canvas. Nothing is added to your real map yet.',
            },
            {
              type: 'media',
              id: 'ai-map-topic',
              caption: 'Mapping a topic: suggested ideas appear as dashed ghost cards with a bar at the top showing “N suggested ideas · Add N · Discard”.',
              alt: 'Canvas with dashed suggestion cards connected in a tree and a top bar to add or discard the suggestions.',
              mock: { kind: 'canvas', title: 'Suggested ideas', labels: ['Topic · Later school start times', 'Question · Does sleep improve?', 'Variable · Bedtime routine', 'Finding · Grades +0.2'] },
            },
          ],
        },
        {
          id: 'reviewing-ghosts',
          title: 'You choose what stays',
          blocks: [
            {
              type: 'list',
              items: [
                'Click a ghost card to leave it out — it dims and the count on the bar drops. Click again to include it.',
                'Solid connectors between included ghosts show which cards will be connected when you add them.',
                'Choose **Add N** to turn the included suggestions into real cards, or **Discard** to clear them all. Press `Escape` to discard while suggestions are showing.',
                'While a suggestion is being generated, a toast shows progress and offers **Stop**. Nothing is written to the canvas until you press Add.',
              ],
            },
            {
              type: 'p',
              text: 'Accepted cards record that AI suggested them, in the card’s provenance. The Integrity drawer later lists them under AI contributions, so you never have to remember which cards started as suggestions.',
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Sifting a topic map',
              body: 'A topic map on school start times might suggest ten cards. Keep the topic, the two research questions, the sleep and grades variables, and one method hint. Leave out the cards that assume a private school or a university sample. You are not rejecting the feature; you are choosing what is true for your study.',
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Suggestions are drafts, not sources',
              body: 'A ghost card that says “Research shows X” has no source behind it yet. Treat it as a question to check, not a finding. Only cards backed by a real source and passage should support a conclusion.',
            },
          ],
        },
        {
          id: 'expand-idea',
          title: 'Suggest connected ideas from one card',
          blocks: [
            {
              type: 'p',
              text: 'Hover a card and click the sparkle button in its hover toolbar. Root reads the card and its nearest neighbours, then suggests connected ideas placed around that branch as ghost cards. The same review bar appears: click to exclude, Add to keep, Discard to throw them away.',
            },
            {
              type: 'p',
              text: 'This works well when a card feels stuck: a vague finding, a question with no method, or a topic with no clear sub-questions. It is less useful when you already know the next step — adding the card yourself is faster.',
            },
            {
              type: 'try',
              title: 'Map one topic, keep three ideas',
              body: 'Open a fresh project, use AI → Map a topic with a question you genuinely have, and add at most three suggested cards. Then connect one of them to a card of your own.',
              action: { label: 'Open Root', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'AI suggestions arrive as ghost cards and leave nothing behind until you accept them. Keep the few ideas that sharpen your study and leave the rest out.',
    },
    {
      slug: 'ai-panel-and-writing',
      title: 'Ask, gap check, tidy, script and AI in the writing flow',
      summary: 'Use the four AI panel tabs, draft or rewrite document text, extract evidence and check a project without giving up authorship.',
      minutes: 9,
      objectives: [
        'Ask questions grounded in your project and read answers with their citations',
        'Run Gap check and Tidy, and know what each changes or leaves untouched',
        'Use AI for drafting, rewriting, capturing ideas, research, evidence extraction and walkthrough notes',
      ],
      sections: [
        {
          id: 'ai-panel',
          title: 'The AI panel: four tools',
          blocks: [
            {
              type: 'p',
              text: 'Choose **Ask your project**, **Gap check** or **Tidy suggestions** from the AI menu to open the side panel. A fourth tab, **Script**, is for presentations. The panel stays open while you work on the canvas, and starts fresh for each project.',
            },
            {
              type: 'features',
              items: [
                { name: 'Ask', tag: 'Grounded Q&A', text: 'Ask a question about this project. Answers come only from your ideas and documents, and cite them, so you can click through to the card or passage behind a statement. Follow-up questions keep context; Clear starts a new conversation. Available on Free.' },
                { name: 'Gap check', tag: 'Pro', text: 'Runs an AI review for weak spots the deterministic rules cannot see, such as unsupported conclusions, uncited claims or contradictions. Results appear in the Research Review under “Worth strengthening”, where you can dismiss them or jump to the card. Not a grade; a list of things to look at.' },
                { name: 'Tidy', tag: 'Suggestions', text: 'Proposes better card types, clearer titles and missing connectors. Review each suggestion, tick the ones you want, then Apply. Dismiss discards the batch. Applied changes are recorded as AI-assisted.' },
                { name: 'Script', tag: 'Walkthrough notes', text: 'Writes speaker notes for each idea in a walkthrough, in presentation order, for the whole canvas or the selected cards. Copy the notes, or press Present to start the walkthrough with notes visible. Available on Free.' },
              ],
            },
            {
              type: 'media',
              id: 'ai-panel-ask',
              caption: 'The AI panel on the Ask tab: a question, an answer with citations to cards and documents, and follow-up input at the bottom.',
              alt: 'AI side panel with Ask, Gap check, Tidy and Script tabs, showing an answer with citations to project cards.',
              mock: { kind: 'panel', title: 'AI panel', labels: ['Ask · What evidence supports later starts?', 'Answer: +34 min sleep [Finding]', 'Also 0.2 grade rise [Finding]', 'Gap check · Tidy · Script'] },
            },
          ],
        },
        {
          id: 'ai-writing',
          title: 'AI in the document',
          blocks: [
            {
              type: 'p',
              text: 'With a document open, AI appears in three places, each one an offer rather than an automatic edit:',
            },
            {
              type: 'list',
              items: [
                '**Draft with AI** (Pro) — from the document start page, draft a first version from a selected branch or a multi-card selection, citing each idea. You then edit it as your own draft.',
                '**Rewrite** — select text and open the bubble menu’s AI options: Improve, Shorten, Expand or Continue. The rewritten text is shown for you to keep or replace, never applied silently. Available on Free.',
                '**Make ideas** — select a passage and ask AI to suggest several connected ideas on the canvas from it. Suggestions arrive as ghost cards, and the selection can be cited back. Available on Free.',
              ],
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'Where AI helps most',
              body: 'Use it to get unstuck — a first outline, a shorter version of a clumsy paragraph, a list of possible themes you had not noticed. Do not use it to invent sources, statistics or citations. Root’s checked features ground their output in your verified library.',
            },
          ],
        },
        {
          id: 'ai-across-project',
          title: 'AI across the rest of the project',
          blocks: [
            {
              type: 'p',
              text: 'Several features bring AI into specific research tasks. Each one is gated by plan, shows its model and count in provenance, and keeps the researcher in the accepting seat:',
            },
            {
              type: 'table',
              headers: ['Task', 'Where it lives', 'What you get'],
              rows: [
                ['Research a question', 'Inspector, on a Question or Finding card (Pro)', 'Searches configured sources and suggests findings or questions with sources, as candidates you accept.'],
                ['Extract evidence', 'Library entry detail (Free)', 'Structured evidence items with quoted passages and confidence, accepted or rejected per item.'],
                ['Discover papers', 'Evidence Library (Pro)', 'Scholarly registry results that fit your project’s topic and questions.'],
                ['Methodology proposal', 'Methodology drawer (Free)', 'Candidate method cards with justification and ruled-out alternatives.'],
                ['Compare with literature', 'Finding inspector or Interpretation drawer (Free)', 'Passage-anchored comparisons and interpretation proposals.'],
                ['AI checks', 'Checks panel (Pro)', 'Proposed Theme cards and connectors drawn from verified evidence passages, shown as ghosts.'],
                ['Describe images', 'Card inspector (Free)', 'Captions and text read from attached images.'],
              ],
            },
            {
              type: 'p',
              text: 'Every accepted AI contribution is stamped with the feature and model that produced it. You can see them all in **More tools → Integrity**, which is covered in the trust lessons.',
            },
            {
              type: 'try',
              title: 'Ask, then check a citation',
              body: 'Open the AI panel, ask one question about your project, and click a citation in the answer. If the answer cites something that does not really support it, note that — you have just done the most important kind of source checking.',
            },
          ],
        },
      ],
      takeaway: 'The AI panel can answer from your project, check for gaps and tidy cards, but every suggestion is a draft. Keep citations honest and let Integrity show what AI helped with.',
    },
  ],
};
