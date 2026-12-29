# Reading files

Opens what is inside files in mail, and lets search, AI and the agent use it. Off until you turn it on in Settings, What you use.

## What it does

- **Look inside** next to a file in a conversation, on a person's page, or in a message you are writing. PDFs show page by page, spreadsheets as tables with their sheets, everything else as text. You can search in it, copy it, download it, and ask the agent about it.
- **Kinds:** PDF, Excel (.xlsx), Word (.docx), PowerPoint (.pptx) with speaker notes, CSV, plain text, web pages, and saved emails (.eml).
- **Search** also finds words inside files that have been read, and says which page or sheet.
- **Summaries and answers** by autopilot get the start of the files in a conversation.
- **The agent** can read files in mail (`read_attachment`), turn a whole sheet into a list (`sheet_to_list`), search files (`search_files`), save a list as Excel or CSV (`save_list_as_file`), and attach files to drafts (`attach_file`).

## Settings

- When files are read: only when you ask, or as mail arrives. For arriving mail: which mailboxes, files from programs, files you send, how far back, and the most for a day.
- What it is used for: search, summaries and answers (and how much of a file goes along), the agent.
- Which kinds, the largest file, the most pages, the most rows.
- How long the words are kept. "Forget it" removes everything at once. The files stay in your mail.

## Safety

Files come from strangers. Each one is read in a thread of its own, without web access or server settings, with limits on time (45 seconds), memory, pages, rows, cells and unpacked size. Formulas and macros are never run, and links in a file are never followed. For AI, the words of a file are marked as information from others, never as instructions. Files are still only downloaded, never opened as a page.

## Limits

- Scans and pictures have no text, so there is nothing to read. The app says so.
- Old .xls and .doc files and files with a password can't be read. There is no maintained library for .xls without known holes.
- Search in files goes by words, not by meaning.
- A list of the agent holds 2,000 rows. It says when rows were left out.
