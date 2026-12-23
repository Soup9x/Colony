# Local AI

A box on the dashboard to ask the AI model on your own server.

## Setting it up

1. **On the AI server**, make it reachable from the machine Colony runs on. Ollama answers only
   its own machine until you set `OLLAMA_HOST=0.0.0.0`. On Linux, run
   `sudo systemctl edit ollama`, add the lines below, then `sudo systemctl restart ollama`:

   ```ini
   [Service]
   Environment="OLLAMA_HOST=0.0.0.0"
   ```

   Install a model too, for example `ollama pull llama3.2`. **Ollama has no password:** anyone
   who can reach port 11434 can use it, so allow only Colony's machine in the firewall.

2. **In Colony**, add it under **Admin → Integrations**. _Test connection_ says which version
   answered and how many models it has.

   | Integration              | For                                             | Usual address                                              |
   | ------------------------ | ----------------------------------------------- | ---------------------------------------------------------- |
   | Ollama                   | Ollama                                          | `http://192.168.1.20:11434`                                |
   | OpenAI-compatible server | llama.cpp, LM Studio, vLLM, LocalAI, and others | port `8080` (llama.cpp), `1234` (LM Studio), `8000` (vLLM) |

3. **On a board**, add the **Ask AI** widget and choose the integration in its settings.

## Using it

Enter sends, Shift+Enter starts a new line. The answer appears as it's written, and **Stop**
ends it. The model can be changed above the chat; the choice is remembered in that browser. The
widget's settings say which one to start with, and can hold instructions that go along with
every question ("Answer briefly. I run Proxmox and Debian.").

The first question after a while is slow: the server has to load the model first.

## Privacy

- Questions go from Colony to your server and nowhere else.
- Colony doesn't store them: a chat is kept in memory only, for you alone, until you press
  **New chat**, Colony restarts, or it hasn't been used for 12 hours. Colony's logs say that
  something was asked, not what.
- Only admins can ask. Viewers and visitors of a public board see the box without the chat, and
  the names of the models.

## Limits

- The model knows nothing about your homelab and can't do anything in Colony.
- A question has at most 8,000 characters, a chat 50 questions. With a long chat, the oldest
  questions are no longer sent along.
- Pictures and files aren't supported, and what a reasoning model thinks isn't shown.
- A server that stays silent for 5 minutes, or an answer that takes 30, is given up on.
