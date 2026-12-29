# Voice

Speak instead of typing. Off until it is turned on under Settings, The app.

- **The microphone** is in the search line, in new tasks, in answers and in new messages. Words show up as you say them, or a moment after.
- **Answers read out loud:** when you asked by voice, always, or never. Any answer of the agent can be read out from its menu.
- **Start right away** begins a task as soon as you stop talking.

## Who turns speech into text

- **The browser**, in Chrome, Edge and Safari. It sends what you say to its maker.
- **This server**, with any service that has OpenAI's address for transcription, such as a Whisper server of your own. Recordings are not kept.

```bash
SPEECH_BASE_URL=http://localhost:8000/v1
SPEECH_MODEL=whisper-large-v3
SPEECH_API_KEY=
```
