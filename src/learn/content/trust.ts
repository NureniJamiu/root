import type { Track } from '../types';

export const trustTrack: Track = {
  id: 'trust',
  title: 'Checks, trust & sharing',
  kicker: 'Trust',
  summary: 'Run Checks and Research Review, read the Integrity drawer, share with a supervisor and keep your work safe.',
  outcome: 'You know what Root can check, what only you can decide, and how to trace every claim, AI contribution and version.',
  color: 'accent',
  lessons: [
    {
      slug: 'checks-and-review',
      title: 'Checks and Research Review',
      summary: 'Use the Checks panel for rule-based issues and the Research Review drawer to see what is missing, what is worth strengthening and what needs your judgement.',
      minutes: 8,
      objectives: [
        'Open Checks from the rail and filter automatic checks by severity',
        'Read the three Research Review groups and jump from an item to the card or passage it concerns',
        'Run AI checks on Pro, dismiss a check, and know why no numeric score exists',
      ],
      sections: [
        {
          id: 'automatic-checks',
          title: 'Automatic checks: what rules can prove',
          blocks: [
            {
              type: 'p',
              text: 'Open **Checks** under Extensions in the rail. The panel is deterministic: every issue comes from a named rule, and the rule badge on each item shows its id on hover. Nothing here is an AI opinion. Typical checks include:',
            },
            {
              type: 'list',
              items: [
                'A **Conclusion** with no supporting evidence, or one that ignores a contradicting finding.',
                'A **Finding** or **Interpretation** with no source, no comparison, or a Theme with no evidence behind it.',
                'A **source or passage anchor** that points to a missing library entry, a missing version, or a connector that claims evidence without a passage.',
                'A research question with no objective, an objective with no question or instrument item, or a hypothesis with no variable.',
                'A method that does not fit itself: approach and design mismatch, design and instrument mismatch, an analysis that cannot answer the question, an experimental design with no control.',
                'A connector that does not fit the card types it joins.',
              ],
            },
            {
              type: 'p',
              text: 'Use the **All**, **Missing or broken** and **For you to decide** filters to separate hard problems from judgement calls. Each card points at the cards it concerns; clicking the card selects it on the canvas so you can fix it in place.',
            },
            {
              type: 'media',
              id: 'trust-checks-panel',
              caption: 'The Checks panel over the workspace: automatic checks above, each with a severity badge, kind badge, hint and links to the cards involved, then AI checks below.',
              alt: 'Checks panel listing structural and citation checks with severity filters and links to affected cards, and an AI checks section.',
              mock: { kind: 'panel', title: 'Checks', labels: ['Missing or broken · 2', 'For you to decide · 1', 'Conclusion has no supporting evidence', 'Finding has no source', 'AI checks · Run AI checks'] },
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Dismissing hides a check, not the problem',
              body: 'Dismissing an automatic check is for issues you have looked at and decided not to act on. Dismissed items disappear from the count and the panel, but can be shown again in Research Review with **Show dismissed**. If the underlying card changes, the check can come back with a new fingerprint.',
            },
          ],
        },
        {
          id: 'ai-checks',
          title: 'AI checks (Pro)',
          blocks: [
            {
              type: 'p',
              text: 'The **AI checks** section of the Checks panel looks across your accepted evidence for patterns a rule cannot see, such as a Theme that several findings point to or a connector between findings that the evidence supports. On the Free plan the panel says AI checks require Pro; with an own API key or Pro, choose **Run AI checks**.',
            },
            {
              type: 'p',
              text: 'Results appear as AI check entries with a title, explanation and the passage they rest on. Where a run proposes themes or connectors, they open as a **Preview**: tick or untick each proposed theme and connector, then choose **Accept** to place them on the canvas or cancel to clear the proposal. Nothing is placed before you accept, and any accepted cards carry AI provenance.',
            },
            {
              type: 'media',
              id: 'trust-ai-checks-preview',
              caption: 'An AI checks proposal in preview: proposed themes and connectors with checkboxes, ready to accept or clear.',
              alt: 'AI checks preview listing proposed themes and connectors with checkboxes and an Accept button.',
              mock: { kind: 'panel', title: 'AI checks', labels: ['Preview · Cross-paper patterns', 'Proposed themes', '☑ Sleep duration', 'Proposed connectors', 'Accept'] },
            },
          ],
        },
        {
          id: 'research-review',
          title: 'Research Review: the wider picture',
          blocks: [
            {
              type: 'p',
              text: 'Open **Review** under Extensions (the badge beside it counts items that are missing or broken). Research Review gathers automatic checks and the AI review into one drawer and sorts every item into three groups:',
            },
            {
              type: 'features',
              items: [
                { name: 'Missing or broken', tag: 'Automatic checks', text: 'Deterministic issues: unsupported claims, unanchored evidence, mismatched method cards, missing citation metadata. Fix these first.' },
                { name: 'Worth strengthening', tag: 'AI review', text: 'Weaker patterns from the AI check, such as uncited statements in a document or a claim that only partly matches its passage. It is a prompt to look, not a verdict.' },
                { name: 'For you to decide', tag: 'Judgement', text: 'Contradictions between findings, open questions, and matters the AI explicitly abstains on. Root will not choose for you.' },
              ],
            },
            {
              type: 'p',
              text: 'Each item shows its origin (Automatic check or AI check), its research stage, a description and, where relevant, the exact quoted passage. Object links jump straight to the card, document passage, library entry or anchored passage. The **Export Markdown** button downloads the current report for a supervision meeting or your own notes.',
            },
            {
              type: 'media',
              id: 'trust-research-review',
              caption: 'Research Review: summary counts for the three groups, source and consistency summary, AI review control, filters and items with jump links.',
              alt: 'Research Review drawer showing summary counts for missing or broken, worth strengthening and for you to decide, followed by review items with linked cards.',
              mock: { kind: 'panel', title: 'Research Review', labels: ['Missing or broken · 2', 'Worth strengthening · 1', 'For you to decide · 1', 'Export Markdown', 'Run AI check', 'Open methodology →'] },
            },
          ],
        },
        {
          id: 'review-ai',
          title: 'Running and reading the AI review',
          blocks: [
            {
              type: 'p',
              text: 'On Pro (or with your own key), **Run AI check** — or **Gap check** from the AI menu — asks a model to read the project for weak spots the rules cannot detect. When it finishes, the drawer shows when it last ran and with which model. **Check again** reruns it. On Free the drawer explains that the AI review is part of Pro, while automatic checks stay available.',
            },
            {
              type: 'callout',
              tone: 'note',
              title: 'Why there is no score',
              body: 'Root deliberately does not show a percentage or grade in Checks or Research Review. Research quality is not a single number, and a score invites you to chase it instead of fixing the actual issue. Counts by category and plain-language items tell you more.',
            },
            {
              type: 'try',
              title: 'Clear the missing or broken list',
              body: 'Open Research Review, filter to **Missing or broken**, and click through each item to its card. Fix the easy ones — a missing source, a mismatched design category — and leave the judgement calls for your next supervision meeting.',
              action: { label: 'Open a project', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'Checks list provable issues by rule; Research Review sorts everything into missing or broken, worth strengthening, and for you to decide. Fix the first, read the second, and make the call on the third.',
    },
    {
      slug: 'integrity-and-limitations',
      title: 'Integrity: trace where everything came from',
      summary: 'Read the five sections of the Integrity drawer: AI contributions, citation verification, claim verification, consistency checks and limitations.',
      minutes: 7,
      objectives: [
        'Open the Integrity drawer and explain what it does and does not claim to do',
        'Read each of its five sections and use the links to focus cards',
        'Find the limitations on the canvas and understand what the AI is told about them',
      ],
      sections: [
        {
          id: 'what-integrity-is',
          title: 'Traced, not detected',
          blocks: [
            {
              type: 'p',
              text: 'Open **More tools → Integrity & sources** from the workbench header. The drawer shows what can be traced to a source and what came from an AI. At the top it states its limit plainly: Root does not offer plagiarism or AI-detection checks, carries no score, and is not a verdict.',
            },
            {
              type: 'media',
              id: 'trust-integrity-drawer',
              caption: 'The Integrity drawer: the non-goal notice at the top, then five sections A to E with counts and lists.',
              alt: 'Integrity drawer with sections for AI contributions, citation verification, claim verification, consistency checks and limitations.',
              mock: { kind: 'panel', title: 'Integrity', labels: ['No score · Traced, not detected', 'A · AI contributions', 'B · Citation verification', 'C · Claim verification', 'D · Consistency checks', 'E · Limitations'] },
            },
          ],
        },
        {
          id: 'sections',
          title: 'The five sections',
          blocks: [
            {
              type: 'features',
              items: [
                { name: 'A · AI contributions', tag: 'Provenance', text: 'Counts cards and connectors by origin: from you, from AI, extracted, imported, and unrecorded (older work that predates provenance). Lists each AI contribution with its feature, model, date, and whether it was edited since or extracted from a passage. Click a card name to focus it.' },
                { name: 'B · Citation verification', tag: 'Sources', text: 'Counts accepted sources, how many have full text, are metadata only, or have incomplete metadata. Shows unresolved source links, unresolved passages and evidence connectors without a passage. Flags missing citation fields and possible duplicates matched by DOI or title and year.' },
                { name: 'C · Claim verification', tag: 'AI review', text: 'Lists the claims from the latest AI review that are worth strengthening. If no AI review has run, it says so and points to the gap check in Research Review.' },
                { name: 'D · Consistency checks', tag: 'Rules', text: 'Counts contradictions, conflicts and rule findings, shows which rules fired and how often, and lists the items with their severity.' },
                { name: 'E · Limitations', tag: 'Honesty', text: 'Lists every limitation connector on the canvas — the limits you have recorded against interpretations and conclusions. An expandable note explains what the AI is told about limitations when it compares or reviews your work.' },
              ],
            },
            {
              type: 'callout',
              tone: 'example',
              title: 'Reading a card’s history',
              body: 'Under A, a Finding might read “ai.map · claude-sonnet · 2026-03-04” — proposed when you mapped a topic and accepted that day. Under B, the same project shows two accepted sources with full text and one metadata only. Under E, a Limitation card says “One school, one term”. Together they tell a reader more than a similarity score ever could.',
            },
          ],
        },
        {
          id: 'limitations',
          title: 'Recording limitations as part of the map',
          blocks: [
            {
              type: 'p',
              text: 'A limitation is a real constraint on what your findings can support: a small or single-site sample, self-reported measures, a short follow-up, a confound you could not control. Record each one as a **Limitation** card and connect it to the interpretation or conclusion it qualifies with **notes-limitation**. The rule engine for conclusions that ignore conflicting findings and the Integrity drawer both read these links.',
            },
            {
              type: 'p',
              text: 'When Root asks AI to compare a finding with literature or to review the project, it includes the project’s recorded limitations in the prompt and asks the model to state the limits it sees. The expandable note in section E spells out that policy so you know what context the model received.',
            },
            {
              type: 'try',
              title: 'Audit one project',
              body: 'Open Integrity and read all five sections. For every AI contribution, open the card and decide whether you would keep it if it had come from a stranger. For every source without full text or with missing metadata, fix it or note why it stays.',
            },
          ],
        },
      ],
      takeaway: 'Integrity is a trace, not a score: it shows AI provenance, citation health, review findings, consistency issues and the limitations you recorded.',
    },
    {
      slug: 'sharing-and-feedback',
      title: 'Share with a supervisor or viewer and collect feedback',
      summary: 'Invite people by email, understand the supervisor and viewer roles, and use anchored comments that show what else a change might affect.',
      minutes: 7,
      objectives: [
        'Invite a supervisor or viewer by email and manage pending invitations',
        'Know what each role can see and do in a shared project',
        'Comment on an idea, reply, resolve, and read the Potentially affected section',
      ],
      sections: [
        {
          id: 'roles',
          title: 'Owner, supervisor, viewer',
          blocks: [
            {
              type: 'p',
              text: 'Choose **Share** in the workbench header on a project you own. A project has one owner (you) and any number of people you invite. There are two roles:',
            },
            {
              type: 'features',
              items: [
                { name: 'Supervisor', tag: 'Read and comment', text: 'Can open the shared project, read the canvas and documents, and leave feedback on research objects. Cannot edit cards or documents, and cannot delete the project.' },
                { name: 'Viewer', tag: 'Read only', text: 'Can read the project and its documents, with no editing and no commenting.' },
              ],
            },
            {
              type: 'p',
              text: 'In a shared project the title is fixed, there is no Add Idea button or editing toolbar, and the Evidence Library is not available. Shared projects appear under **Shared with you** in the rail with their role beside the name.',
            },
            {
              type: 'p',
              text: 'The project owner is the only person who can invite people, change access, open version history, export the project, restore or delete it, or manage documents. Sharing gives access to that project only — never to your whole Evidence Library.',
            },
          ],
        },
        {
          id: 'inviting',
          title: 'Invite someone and manage access',
          blocks: [
            {
              type: 'steps',
              items: [
                { title: 'Open Share', body: 'Click **Share** in the header. In the Access dialog, enter the email address of the person you want to invite.' },
                { title: 'Choose a role', body: 'Pick **Supervisor** if they should leave feedback, or **Viewer** if they only need to read. Choose **Invite**.' },
                { title: 'They accept from the invitation link', body: 'Root emails an invitation link. The recipient signs in or registers with the same email address and opens the project from the link.' },
                { title: 'Manage people and pending invitations', body: 'The dialog lists people with access and pending invitations with their role and expiry date. You can revoke a pending invitation, or remove someone’s access; their invitation link or access stops working.' },
              ],
            },
            {
              type: 'media',
              id: 'trust-share-dialog',
              caption: 'The Share dialog: invite by email with a role selector, people with access, and pending invitations with revoke controls.',
              alt: 'Share dialog with an email field, role selector set to Supervisor, an Invite button, a list of people with access and pending invitations.',
              mock: { kind: 'modal', title: 'Share this project', labels: ['Invite by email', 'Role · Supervisor / Viewer', 'Invite', 'People with access', 'Pending invitations'] },
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Invitations expire and belong to an email',
              body: 'A pending invitation is tied to the address it was sent to and shows an expiry date. If your supervisor uses a different address than the one you typed, revoke the invite and send a new one to the address they actually use.',
            },
          ],
        },
        {
          id: 'comments',
          title: 'Feedback on research objects',
          blocks: [
            {
              type: 'p',
              text: 'Select an idea and scroll to **Feedback** in the inspector. The owner and supervisors can comment; viewers only read. Each thread belongs to that object, so a comment about a finding stays attached to the finding rather than living in an inbox somewhere else. Cards with open comments show a small count badge on the canvas.',
            },
            {
              type: 'list',
              items: [
                'Write a comment and choose **Comment**. Replies indent under the root comment; use **Reply** on any open comment.',
                'The author or the project owner can **Resolve** a thread (it stays readable, marked Resolved) or reopen it, and can delete a comment they wrote. Deleted comments keep their place with the author’s name and a “Deleted” note while replies stay visible.',
                'The header shows how many open threads the object has. Resolved and deleted threads do not count.',
              ],
            },
            {
              type: 'p',
              text: 'Below the thread, **Potentially affected** lists the ideas downstream of the object that a change could ripple into. If a document section was anchored to the object, the panel also notes which document anchors it — so a supervisor can see, while writing feedback, what the author will need to revisit.',
            },
            {
              type: 'callout',
              tone: 'tip',
              title: 'A useful feedback habit',
              body: 'Ask for comments at the level of one card or claim: “This finding says 34 minutes, but the passage on page 7 reports 31 — which is it?” Specific, anchored comments are easier to resolve and leave a clean record for the next meeting.',
            },
            {
              type: 'try',
              title: 'Share with a partner and comment once',
              body: 'Invite a colleague as supervisor, open the project with them, and leave one comment on a finding and one reply on a conclusion. Resolve the resolved one.',
              action: { label: 'Open a project', to: '/dashboard' },
            },
          ],
        },
      ],
      takeaway: 'Supervisors read and comment; viewers read. Invitations are by email, and comments live on the object with a warning about what else the change may affect.',
    },
    {
      slug: 'history-export-and-account',
      title: 'History, export, trash, settings and your account',
      summary: 'Restore earlier versions, download a whole project, recover deleted projects, and manage your profile, password, plan and data.',
      minutes: 8,
      objectives: [
        'Read version history, filter changes, and restore a saved version safely',
        'Export a whole project as ZIP or JSON and understand what is included',
        'Use Trash to restore or purge a project, and manage profile, theme, AI, billing and account erasure',
      ],
      sections: [
        {
          id: 'history',
          title: 'Version history and restoring a version',
          blocks: [
            {
              type: 'p',
              text: 'The owner can open **More tools → Version history**. The History drawer has two parts: a chronological list of **What changed** (who did what and when) and a list of **Saved versions** — bounded snapshots of the project.',
            },
            {
              type: 'p',
              text: 'The change list can be filtered by actor (Anyone, You, Supervisor, System) and by action. Expand an event to see the actor, action, object, time and a summary of what changed. Filters do not affect the saved versions list.',
            },
            {
              type: 'p',
              text: 'To go back, choose **Restore** beside a version and confirm **Replace with vN**. The current canvas is saved first, so restoring is itself reversible, and the timestamped snapshot becomes the canvas state. Restoring replaces the canvas; individual documents are not rolled back by this action.',
            },
            {
              type: 'media',
              id: 'trust-history-drawer',
              caption: 'The Version history drawer: filters and a timeline of changes above, and saved versions with Restore controls below.',
              alt: 'Version history drawer with actor and action filters, a timeline of change events and a list of saved versions with restore buttons.',
              mock: { kind: 'panel', title: 'Version history', labels: ['What changed · Today', 'Moved card · Finding', 'Saved version · Version 12', 'Restore', 'Replace with v12'] },
            },
          ],
        },
        {
          id: 'project-export',
          title: 'Export the whole project (your backup)',
          blocks: [
            {
              type: 'p',
              text: '**More tools → Export project…** downloads the entire project rather than one document. Choose a format:',
            },
            {
              type: 'table',
              headers: ['Format', 'What it contains'],
              rows: [
                ['ZIP archive', 'A backup folder with Markdown documents and images. Tick **Include original source files** to add the library PDFs and files the project used.'],
                ['JSON', 'One machine-readable file with the canvas, documents, comments, history and cited sources.'],
              ],
            },
            {
              type: 'p',
              text: 'Document export (Word, PDF, Markdown, BibTeX) is separate: it lives in the document header and turns one document into a submission or bibliography. Project export is the right thing to run before a big restructure, or at the end of a term.',
            },
            {
              type: 'callout',
              tone: 'warning',
              title: 'Export before you purge',
              body: 'A project deleted forever cannot be recovered from Root. Download a project export first if there is any chance you will want the map, comments or history later.',
            },
          ],
        },
        {
          id: 'trash',
          title: 'Trash, restore and delete forever',
          blocks: [
            {
              type: 'p',
              text: 'To remove a project, hover its row in the rail and use the trash control, or choose delete from the project controls. Confirm **Move to trash**. The project leaves your list and cannot be opened while it is in the trash. A **Trash** section appears at the bottom of the rail whenever it has something in it.',
            },
            {
              type: 'list',
              items: [
                'Open **Trash** in the rail to see each deleted project and the date it will be permanently deleted. The default restore window is thirty days.',
                '**Restore** returns the project to your list with its canvas, documents and history.',
                '**Delete forever** purges it immediately after confirmation. When the restore window ends, a background sweep deletes it anyway, along with its rows and stored files.',
                'Deleting a document inside a project is separate and immediate: the confirmation says it cannot be undone, so export or copy anything you need first.',
              ],
            },
            {
              type: 'media',
              id: 'trust-trash',
              caption: 'The Trash section at the bottom of the rail: each project shows when it will be deleted, with Restore and Delete forever.',
              alt: 'Sidebar Trash section listing a deleted project with a deletion date, a Restore button and a Delete forever button.',
              mock: { kind: 'card', title: 'Trash · 1', labels: ['Later school start times', 'Deletes 14 May', 'Restore', 'Delete forever'] },
            },
          ],
        },
        {
          id: 'settings-profile',
          title: 'Profile, settings and account',
          blocks: [
            {
              type: 'p',
              text: 'Open your name in the rail for the profile menu, or **Settings** for the settings page. Both are account pages with tabs back to the workspace, profile and settings.',
            },
            {
              type: 'features',
              items: [
                { name: 'Profile', tag: 'Account', text: 'Change the display name shown on comments and shared projects, change your sign-in email, and change your password. Changing the password signs out your other devices.' },
                { name: 'Settings → General & Appearance', tag: 'Workspace', text: 'Choose the theme — Light, Dark or Match system — and the default view the workspace opens with: Canvas, Split or Write.' },
                { name: 'Settings → AI & Models', tag: 'AI', text: 'See monthly usage, choose the model, add or remove your own provider API keys and test the connection. Detailed in the AI track.' },
                { name: 'Settings → Plan & Billing', tag: 'Plan', text: 'See your plan, current allowance, which features are included, and upgrade to Pro or manage billing. The same panel links to the privacy page.' },
              ],
            },
            {
              type: 'p',
              text: 'To erase your account, open the **Privacy** page while signed in and use **Erase this account**. You confirm by typing “erase my account”. Erasure deletes your projects, library, memberships and sign-in rows; usage and billing rows remain only under an opaque hash so accounting can reconcile. Signing out from the profile menu ends your session on this device.',
            },
            {
              type: 'try',
              title: 'Make a safety copy and check your settings',
              body: 'Export one project as a ZIP, open Settings → General & Appearance to set your preferred theme and default view, and confirm your display name is what you want supervisors to see.',
              action: { label: 'Open settings', to: '/settings' },
            },
          ],
        },
      ],
      takeaway: 'History restores the canvas safely, project export backs up everything, Trash holds deleted projects for thirty days, and Settings controls how Root looks and works for you.',
    },
  ],
};
