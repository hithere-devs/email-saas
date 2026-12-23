# Email SaaS - AI-Powered Email Client

A modern, AI-enhanced email client built with Next.js, inspired by Superhuman. This application provides a fast, keyboard-first email experience with powerful AI features for composing, searching, and managing emails efficiently.

## 🌟 Overview

This is a full-stack SaaS application that reimagines email management by combining a sleek, intuitive interface with cutting-edge AI capabilities. The platform integrates with Google and Office365 email accounts via the Aurinko API, providing a unified inbox experience with advanced features like vector-based semantic search, AI-powered email composition, and intelligent thread management.

## ✨ Key Features

### 🤖 AI-Powered Features

1. **AI Smart Compose**

   - Context-aware email generation using OpenAI GPT models
   - Analyzes thread history to generate relevant responses
   - Streams AI-generated content in real-time for better UX
   - Understands sender information and conversation context

2. **AI Chat Assistant**

   - Embedded AI assistant for answering questions about your emails
   - Vector-based semantic search using OpenAI embeddings
   - Searches through your email history to provide contextual answers
   - Helps with email composition and provides suggestions

3. **Semantic Search**
   - Vector-based search using Orama search engine
   - Converts emails into 1536-dimensional embeddings for semantic matching
   - Find emails by meaning, not just keywords
   - Lightning-fast full-text and semantic search capabilities

### ⌨️ Productivity Features

1. **Keyboard-First Navigation**

   - KBar command palette (⌘+K) for quick actions
   - Vim-style keyboard shortcuts for power users
   - Quick navigation between inbox, drafts, and sent folders
   - Account switching with keyboard shortcuts
   - Theme switching (⌘+T for dark/light mode)

2. **Advanced Email Management**

   - Thread-based conversation view
   - Multi-account support (Google & Office365)
   - Real-time email synchronization using delta tokens
   - Rich text email editor with TipTap
   - Email composer with formatting toolbar
   - Reply and forward capabilities

3. **Search & Filter**

   - Real-time search across all emails
   - Filter by inbox, drafts, sent, and done status
   - Natural language search queries
   - Instant results with optimized indexing

4. **Smart Organization**
   - Thread grouping and conversation views
   - Mark emails as done for inbox zero workflow
   - Automatic email categorization (inbox/sent/draft)
   - Participant tracking across threads

### 🔒 Security & Authentication

- Secure authentication via Clerk
- OAuth integration with Google and Office365
- Protected API routes with authentication middleware
- User data isolation per account
- Secure token storage and management

### 💳 Monetization

- Stripe integration for premium features
- Premium banner and upgrade prompts
- Subscription management capabilities

## 🏗️ Technical Architecture

### Frontend Stack

- **Framework**: Next.js 14 (App Router)
- **Language**: TypeScript
- **Styling**: Tailwind CSS with custom configurations
- **UI Components**: Radix UI primitives with custom ShadCN components
- **State Management**:
  - Jotai for global state
  - TanStack Query (React Query) for server state
- **Rich Text Editor**: TipTap with custom extensions
- **Command Palette**: KBar for keyboard shortcuts
- **Animations**: Framer Motion
- **Themes**: next-themes for dark/light mode

### Backend Stack

- **API Layer**: tRPC for type-safe APIs
- **Database**: PostgreSQL
- **ORM**: Prisma
- **Authentication**: Clerk
- **Email Integration**: Aurinko API (Google & Office365)
- **AI/ML**:
  - OpenAI GPT-3.5-turbo for chat and composition
  - OpenAI text-embedding-ada-002 for vector embeddings
- **Search Engine**: Orama with vector search plugin
- **Payment Processing**: Stripe
- **Logging**: Logtail for production logging

### Database Schema

The application uses a comprehensive Prisma schema with the following main models:

- **User**: Stores user profile information from Clerk
- **Account**: Email accounts (Google/Office365) with access tokens
- **Thread**: Email conversation threads with status tracking
- **Email**: Individual email messages with full metadata
- **EmailAddress**: Normalized email addresses across all emails
- **EmailAttachment**: File attachments with metadata

Key features of the schema:

- Soft deletes for accounts
- Vector search index storage (oramaIndex JSON field)
- Thread status tracking (done, inbox, draft, sent)
- Full email metadata including headers, sensitivity, classifications
- Relationship tracking between threads and emails

## 🚀 Core Functionality

### Email Synchronization

1. **Initial Sync**

   - Fetches complete email history via Aurinko API
   - Stores emails in PostgreSQL database
   - Builds vector search index with Orama
   - Processes email content with Turndown (HTML to Markdown)

2. **Delta Sync**
   - Uses delta tokens for incremental updates
   - Only syncs new/changed emails since last sync
   - Maintains up-to-date email state
   - Efficient bandwidth usage

### Search System

1. **Vector Search**

   - Converts email bodies to embeddings using OpenAI
   - Stores 1536-dimensional vectors for semantic matching
   - Enables "find similar emails" functionality
   - Powers AI context retrieval for chat

2. **Full-Text Search**
   - Indexes subject, body, sender, and recipient
   - Real-time search with instant results
   - Supports filtering by email status
   - Thread-based result grouping

### AI Integration

1. **Email Composition**

   - Analyzes thread history for context
   - Generates contextually relevant responses
   - Includes user's name and email in generation
   - Streams responses for better UX

2. **Email Assistant**
   - Vector search retrieves relevant email context
   - Provides answers based on actual email history
   - Time-aware responses (includes current timestamp)
   - Conversational interface with streaming

## 📁 Project Structure

```
email-saas/
├── prisma/
│   └── schema.prisma          # Database schema
├── public/                     # Static assets
├── src/
│   ├── app/                   # Next.js app router pages
│   │   ├── api/              # API routes
│   │   │   ├── aurinko/      # OAuth callbacks
│   │   │   ├── chat/         # AI chat endpoint
│   │   │   ├── clerk/        # User webhooks
│   │   │   ├── initial-sync/ # Email sync
│   │   │   └── trpc/         # tRPC endpoints
│   │   ├── landing/          # Landing page components
│   │   ├── mail/             # Main email client UI
│   │   ├── link/             # Account linking
│   │   └── page.tsx          # Home page
│   ├── components/           # Reusable components
│   │   ├── k-bar/           # Command palette
│   │   └── ui/              # ShadCN components
│   ├── hooks/               # Custom React hooks
│   ├── lib/                 # Core utilities
│   │   ├── aurinko.ts       # Email API client
│   │   ├── orama.ts         # Search engine
│   │   ├── embedding.ts     # Vector embeddings
│   │   ├── sync-to-db.ts    # Email sync logic
│   │   └── stripe.ts        # Payment processing
│   ├── server/              # Server-side code
│   │   └── api/
│   │       └── routers/     # tRPC routers
│   └── trpc/                # tRPC configuration
└── package.json
```

## 🛠️ Tech Stack Details

### Core Technologies

- **[Next.js](https://nextjs.org)** - React framework with App Router
- **[TypeScript](https://www.typescriptlang.org/)** - Type-safe JavaScript
- **[Prisma](https://prisma.io)** - Next-generation ORM
- **[PostgreSQL](https://www.postgresql.org/)** - Relational database
- **[tRPC](https://trpc.io/)** - End-to-end type-safe APIs
- **[Tailwind CSS](https://tailwindcss.com/)** - Utility-first CSS
- **[ShadCN UI](https://ui.shadcn.com/)** - Re-usable components

### Third-Party Services

- **[Clerk](https://clerk.com/)** - Authentication & user management
- **[Aurinko](https://www.aurinko.io/)** - Unified email API
- **[OpenAI](https://openai.com/)** - AI models (GPT-3.5 & embeddings)
- **[Orama](https://oramasearch.com/)** - Vector search engine
- **[Stripe](https://stripe.com/)** - Payment processing
- **[Logtail](https://betterstack.com/logtail)** - Log management

### Key Libraries

- **TipTap** - Rich text editor
- **KBar** - Command palette
- **Jotai** - State management
- **TanStack Query** - Data fetching & caching
- **Framer Motion** - Animations
- **Zod** - Schema validation
- **Axios** - HTTP client
- **Turndown** - HTML to Markdown conversion

## 🎯 Features In Progress

1. **AI Summary & Insights**

   - One-click thread summaries
   - Key action items extraction
   - Important dates/deadlines detection

2. **Smart Inbox Organization**

   - AI-powered email categorization
   - Priority inbox with intelligent sorting
   - Advanced thread grouping

3. **Email Scheduling & Follow-up**

   - Smart scheduling suggestions
   - Automated follow-up reminders
   - Time-zone aware sending

4. **Enhanced Privacy & Security**
   - End-to-end encryption
   - Phishing detection
   - Sensitive content warnings

## 🚦 Getting Started

### Prerequisites

- Node.js 18+ or Bun
- PostgreSQL database
- Clerk account for authentication
- Aurinko API credentials
- OpenAI API key
- Stripe account (for payments)

### Installation

1. Clone the repository
2. Install dependencies:

   ```bash
   npm install
   # or
   bun install
   ```

3. Set up environment variables (see .env.example)
4. Run database migrations:

   ```bash
   npm run db:generate
   ```

5. Start the development server:
   ```bash
   npm run dev
   ```

### Database Setup

Use the provided `start-database.sh` script to start a local PostgreSQL instance, or configure your own database connection in the `.env` file.

## 📝 Environment Variables

Required environment variables:

- `DATABASE_URL` - PostgreSQL connection string
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` - Clerk public key
- `CLERK_SECRET_KEY` - Clerk secret key
- `AURINKO_CLIENT_ID` - Aurinko OAuth client ID
- `AURINKO_CLIENT_SECRET` - Aurinko OAuth secret
- `OPENAI_API_KEY` - OpenAI API key
- `STRIPE_SECRET_KEY` - Stripe secret key
- `NEXT_PUBLIC_URL` - Application URL

## 🎨 UI/UX Highlights

- Beautiful landing page with grid backgrounds and gradient effects
- Responsive design (desktop-first for mail client)
- Dark mode support with seamless theme switching
- Smooth animations and transitions
- Professional typography with Geist font
- Accessible components built with Radix UI
- Resizable panels for customizable layout
- Loading states and error handling

## 📄 License

This project was bootstrapped with the [T3 Stack](https://create.t3.gg/).

## 🤝 Contributing

This is a personal project, but feedback and suggestions are welcome!

---

Built with ❤️ using the T3 Stack and modern web technologies.

- [Tailwind CSS](https://tailwindcss.com)
- [Framer Motion]()
- [tRPC](https://trpc.io)
- [Clerk.js]()
- [Aurinko]()
- [Sonner]()
- [Orama]()
- [OpenAI]()
- [Logtail]()
- [Jotai]()
- [KBar]()
- [Turndown]()
- [Zod]()

## Getting Started

To get started with the project, follow these steps:

1. **Clone the repository:**

   ```sh
   git clone https://github.com/its-azharmalik/email-saas.git
   cd email-saas
   ```

2. **Install dependencies:**

   ```sh
   npm install
   ```

3. **Set up environment variables:**
   Create a `.env` file in the root directory and add necessary environment variables.

4. **Run the development server:**

   ```sh
   npm run dev
   ```

5. **Open your browser:**
   Navigate to [http://localhost:3000](http://localhost:3000) to see the application in action.

## Learn More

To learn more about the [T3 Stack](https://create.t3.gg/), take a look at the following resources:

- [Documentation](https://create.t3.gg/)
- [Learn the T3 Stack](https://create.t3.gg/en/faq#what-learning-resources-are-currently-available)
- [create-t3-app GitHub repository](https://github.com/t3-oss/create-t3-app)

---

Feel free to update this README with more specific details about this project.
