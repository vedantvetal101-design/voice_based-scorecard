/**
 * Project content extracted faithfully from the EDI1 Mid-Semester Review PPT
 * "Voice based Cricket Scoreboard" — Group 08, Div F, DESH, VIT Pune (Nov 2026)
 */

window.PROJECT_DATA = {
  meta: {
    course: "Engineering Design and Innovation Project 1 (EDI1)",
    review: "Mid Semester Review — November 2026",
    title: "Voice Based Cricket Scoreboard",
    division: "F",
    group: "08",
    date: "17th Nov 2026",
    department: "Department of Engineering Sciences and Humanities (DESH)",
    institute: "Vishwakarma Institute of Technology, Pune",
    guide: {
      name: "Prof. Mahesh Kurulekar",
      email: "mahesh.kurulekar@vit.edu"
    },
    team: [
      { name: "Viraj Tushar Shinde", prn: "12614234", initials: "VS" },
      { name: "Soumya Verma", prn: "12613540", initials: "SV" },
      { name: "Vedant Popat Vetal", prn: "12611870", initials: "VV" },
      { name: "Vedant Rajendra Ingle", prn: "12610416", initials: "VI" },
      { name: "Vijay Surendra Jangid", prn: "12614944", initials: "VJ" }
    ]
  },

  introduction: [
    {
      title: "Hands-Free Live Scoring",
      body: "An automated, hands-free scoring system that listens to live voice commentary, understands cricket terminology, and instantly updates a digital scoreboard without manual data entry."
    },
    {
      title: "Empowers Grassroots Cricket",
      body: "Allows a single commentator or scorer to manage local and turf match scoreboards effortlessly using just a headset or mobile microphone."
    },
    {
      title: "Eliminates Manual Errors",
      body: "Prevents missed balls, miscounted overs, and manual data-entry delays during fast-paced live play."
    },
    {
      title: "Real-Time Speed (< 1.5 s)",
      body: "Processes voice transcripts, validates cricket rules, and updates the scoreboard visually in under 1.5 seconds."
    }
  ],

  objectives: [
    "Build a domain-specific audio and text dataset consisting of cricket commentary phrases, scorekeeping calls, and localized accent variations.",
    "Fine-tune an Automatic Speech Recognition (ASR) model (Whisper, Wav2Vec 2.0, or DeepSpeech) to accurately transcribe cricket jargon under acoustic interference.",
    "Implement a Natural Language Processing (NLP) module using Named Entity Recognition (NER) to convert raw voice transcripts into structured JSON scoring events.",
    "Develop a Finite State Machine (FSM) to handle match logic, state validation, and automatic cricket rule enforcement.",
    "Deploy a real-time web, mobile, or IoT scoreboard display and evaluate the overall system latency and user accuracy."
  ],

  hardware: [
    { name: "Laptop / Computer", desc: "Used to develop, run, and test the application." },
    { name: "Microphone", desc: "Captures live cricket commentary or spoken umpire calls." },
    { name: "Speaker", desc: "Provides spoken score updates and audio confirmation alerts." },
    { name: "Internet Connection", desc: "Supports online speech-recognition services when used." },
    { name: "Raspberry Pi (Optional)", desc: "Runs the system as a compact standalone field unit." }
  ],

  systemComponents: [
    { name: "Voice Input Module", desc: "Receives live commentary through the microphone." },
    { name: "ASR Module", desc: "Converts the captured speech into clean raw text." },
    { name: "NLP Event Extraction", desc: "Detects scoring events, extras, and wickets from text." },
    { name: "FSM Rule Validation", desc: "Checks each event and maintains a valid match state." },
    { name: "Score Calculation Module", desc: "Updates runs, wickets, overs, run rates, and extras." },
    { name: "Database & Display Modules", desc: "Persist match data and render the live scoreboard." },
    { name: "Voice Feedback Module", desc: "Announces updated scores and confirmation cues." }
  ],

  softwareRequirements: [
    { name: "Python", desc: "Main programming language for the full backend pipeline." },
    { name: "Automatic Speech Recognition (ASR)", desc: "Converts spoken commentary into text (Whisper / Wav2Vec 2.0)." },
    { name: "NLP & NER", desc: "Identifies runs, wickets, boundaries, extras, and commands." },
    { name: "Finite State Machine (FSM)", desc: "Validates events against official cricket scoring rules." },
    { name: "SQLite / MySQL", desc: "Stores match information, player stats, and ball history." },
    { name: "Tkinter / Web UI", desc: "Renders the graphical scoreboard interface." },
    { name: "VS Code / PyCharm", desc: "Primary code editor and development environment." }
  ],

  pythonLibraries: [
    { name: "SpeechRecognition", desc: "Provides an interface for speech-to-text services." },
    { name: "PyAudio", desc: "Captures live audio streams from a connected microphone." },
    { name: "Transformers", desc: "Supports pretrained language and ASR/NLP models." },
    { name: "NLTK / spaCy", desc: "Processes text and extracts cricket-specific entities." },
    { name: "Pygame", desc: "Plays audio alerts and voice-feedback files." },
    { name: "SQLite3", desc: "Lightweight local database storage built into Python." }
  ],

  methodology: [
    {
      phase: "01",
      title: "System Designing",
      body: "A clean, high-contrast user interface was designed specifically for outdoor turf visibility. The scoreboard displays live runs, wickets, overs, current run rate, and batter/bowler summaries in real time. The architecture connects microphone input to a speech-to-text engine, communicating with a real-time scoring state manager and local/cloud database."
    },
    {
      phase: "02",
      title: "Algorithm Development",
      body: "An NLP keyword-mapping and rule-validation algorithm converts spoken phrases such as \"single run\", \"four runs\", \"six\", \"wide ball\", \"no ball\", or \"bowled\" into exact mathematical state transitions. It incorporates turf-cricket rules, automatic strike rotation on odd runs, over completion triggers, and an undo/correction stack for misheard commands."
    },
    {
      phase: "03",
      title: "Coding & Implementation",
      body: "A responsive frontend integrated with a Speech-to-Text API enables hands-free voice capture. Real-time state management guarantees instantaneous scoreboard refreshes. Visual and audio confirmation cues let the umpire or scorer verify every registered ball without interrupting match flow."
    },
    {
      phase: "04",
      title: "Simulation & Testing",
      body: "Full turf cricket matches are simulated to evaluate recognition accuracy and latency under outdoor conditions, including background crowd noise and wind. Unit and integration tests cover consecutive wides and no-balls, free hits, run-outs, innings breaks, and voice command corrections."
    }
  ],

  progress: [
    "Collected relevant data related to voice-based cricket scoring systems.",
    "Gathered information about existing manual and digital cricket scoring methods.",
    "Studied 7 research papers and related voice-to-scoreboard projects.",
    "Identified the core functional and hardware requirements of the proposed system.",
    "Explored hardware components and software technologies required.",
    "Compiled research on ASR, NLP, and Finite State Machine (FSM) design."
  ],

  status: [
    { text: "Initial data collection completed", done: true },
    { text: "Literature review of 7 research papers carried out", done: true },
    { text: "Basic system requirements identified", done: true },
    { text: "Hardware and software stack studied", done: true },
    { text: "Planning and analysis for system development", done: "progress" },
    { text: "Interactive web prototype (Live Demo built here!)", done: true },
    { text: "Full Whisper / Python backend & field testing", done: "progress" }
  ],

  literatureReview: [
    {
      id: 1,
      title: "AI Generated Cricket Score Using NLP",
      authors: "Pranali Wagh, Sahil Desai, Purav Doshi, Advait Narkar",
      venue: "International Journal of Scientific Research in Engineering and Management (IJSREM)",
      date: "March 2025",
      summary: "Proposes a complete framework to capture live microphone or recorded audio commentary of cricket matches. It transcribes spoken commentary using Whisper ASR and applies NLP tokenization and pattern matching to extract match events and update a real-time scoreboard.",
      remarks: "Demonstrates end-to-end voice-to-scoreboard pipeline. Tools: OpenAI Whisper (ASR), Python NLP (tokenization, lemmatization, pattern matching), Random Forest.",
      tags: ["ASR", "NLP", "Scoreboard"]
    },
    {
      id: 2,
      title: "Robust Speech Recognition via Large-Scale Weak Supervision",
      authors: "Alec Radford, Jong Wook Kim, Tao Xu, Greg Brockman, Christine McLeavey, Ilya Sutskever",
      venue: "arXiv Preprint (OpenAI)",
      date: "December 2022",
      summary: "Introduces Whisper, an encoder-decoder Transformer ASR model trained on 680,000 hours of multilingual and multitask weakly supervised audio. The architecture demonstrates exceptional resilience against diverse acoustic environments and crowd interference.",
      remarks: "Provides high zero-shot robustness against background crowd noise and accent variations, making it ideal as the base ASR engine for cricket commentary transcription.",
      tags: ["ASR", "Whisper"]
    },
    {
      id: 3,
      title: "wav2vec 2.0: A Framework for Self-Supervised Learning of Speech Representations",
      authors: "Alexei Baevski, Henry Zhou, Abdelrahman Mohamed, Michael Auli",
      venue: "Advances in Neural Information Processing Systems (NeurIPS) / arXiv",
      date: "June 2020",
      summary: "Proposes a self-supervised speech representation framework that masks latent audio features and solves a contrastive task. This unsupervised pre-training significantly reduces the amount of labeled audio needed for fine-tuning.",
      remarks: "Enables accurate ASR fine-tuning using small domain-specific labeled cricket audio datasets with low Word Error Rate (WER) under acoustic interference.",
      tags: ["ASR", "Fine-Tuning"]
    },
    {
      id: 4,
      title: "Whisper: Courtside Edition — Enhancing ASR Performance through LLM-Driven Context Generation",
      authors: "Yair Ron, Shlomi Gilboa, Tamir Dubnov",
      venue: "arXiv Preprint",
      date: "February 2026",
      summary: "Addresses sports-domain transcription errors where standard ASR models misrecognize player names and sport terminology. Introduces domain-aware context prompts and LLM priors during decoding to correct proper-noun hallucinations.",
      remarks: "Significantly reduces jargon and player-name WER in noisy live sports audio using contextual prompting and multi-agent LLM priors.",
      tags: ["ASR", "Whisper", "Sports"]
    },
    {
      id: 5,
      title: "Automated Knowledge Graph Construction from Cricket Commentary Using NLP and Neo4j",
      authors: "A. Habeeb, S. Abraham",
      venue: "2025 11th International Conference on Smart Computing and Communications (ICSCC / IEEE)",
      date: "July 2025",
      summary: "Extracts match entities such as players, deliveries, runs, and dismissals from unstructured cricket commentary text. Leverages Named Entity Recognition and relation extraction to construct a structured graph database representing match state.",
      remarks: "Validates NLP entity and relation extraction for mapping raw commentary transcripts into structured event representations. Tools: Python NLP, NER, Neo4j.",
      tags: ["NLP", "NER"]
    },
    {
      id: 6,
      title: "Mining Strengths and Weaknesses of Cricket Players Using Short Text Commentary",
      authors: "Satyajit Behera, P. Agrawal, V. S. Vedula",
      venue: "IEEE International Conference on Data Mining / Sports Analytics",
      date: "November 2019",
      summary: "Applies natural language processing and text mining over short ball-by-ball cricket commentary sentences. Extracts fine-grained attributes including bowling lines, shot types, runs scored, and dismissal modes.",
      remarks: "Demonstrates high accuracy in converting short, telegraphic ball-by-ball commentary phrases into structured match event attributes.",
      tags: ["NLP", "Text Mining"]
    },
    {
      id: 7,
      title: "Text-Mining Based Localisation of Player-Specific Events from a Game-Log of Cricket",
      authors: "B. J. Sandesh, G. Srinivasa",
      venue: "International Journal of Information and Decision Sciences",
      date: "January 2017",
      summary: "Develops a sequential event localization and rule-based processing pipeline over ball-by-ball cricket game logs. Tracks state changes, player milestones, and innings progression rules without semantic contradiction.",
      remarks: "Shows how rule-based state validation over sequential delivery logs enforces cricket scoring logic and prevents inconsistent scorecard transitions.",
      tags: ["FSM", "Rule Engine"]
    }
  ],

  voiceCommands: [
    { phrase: "\"dot ball\" / \"no run\"", effect: "0 runs, legal delivery (+1 ball)" },
    { phrase: "\"single\" / \"single run\" / \"one\"", effect: "+1 run, auto strike rotation" },
    { phrase: "\"two runs\" / \"double\" / \"three runs\"", effect: "+2 or +3 runs (odd rotates strike)" },
    { phrase: "\"four\" / \"four runs\" / \"boundary\"", effect: "+4 runs, boundary chime, batter 4s +1" },
    { phrase: "\"six\" / \"sixer\" / \"maximum\"", effect: "+6 runs, six chime, batter 6s +1" },
    { phrase: "\"wide\" / \"wide ball\" / \"wide plus one\"", effect: "+1 (+extra) runs, illegal delivery" },
    { phrase: "\"no ball\" / \"no ball four\" / \"no ball six\"", effect: "+1 (+runs), illegal, activates FREE HIT" },
    { phrase: "\"bye two\" / \"leg bye one\"", effect: "Extras only (bowler not charged), legal" },
    { phrase: "\"bowled\" / \"caught\" / \"lbw\" / \"stumped\"", effect: "Wicket! (FSM rejects on Free Hit)" },
    { phrase: "\"run out\" / \"run out plus one\"", effect: "Wicket! Allowed even on a Free Hit" },
    { phrase: "\"undo\" / \"correction\" / \"last ball wrong\"", effect: "Pops undo stack to revert last ball" },
    { phrase: "\"swap strike\" / \"rotate strike\"", effect: "Manually swaps striker & non-striker" },
    { phrase: "\"new batsman <name>\"", effect: "Updates incoming striker's name" },
    { phrase: "\"new bowler <name>\"", effect: "Switches current bowler & keeps stats" },
    { phrase: "\"next innings\" / \"start second innings\"", effect: "Begins 2nd innings with target set" }
  ]
};
