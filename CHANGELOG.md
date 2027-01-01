# Changelog

All notable changes to the Metaplex CLI will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0] - 2027-01-01

### Changed
- **BREAKING: `mplx genesis bucket add-launch-pool` and `mplx genesis bucket add-presale`**: `--endBehavior <bucket>:<bps>` is now required, and its percentages must total exactly 10000. The Genesis program refuses to finalize a launch without this. Scripts that omit it now fail before any transaction is sent.
- **BREAKING: `mplx genesis bucket add-launch-pool`**: `--minimumQuoteTokenThreshold` now requires `--failureReallocation <bucket>:<bps>`, also totalling exactly 10000. It says which unlocked bucket gets the base tokens if the raise fails.
- **BREAKING:** each `--endBehavior` percentage must be from 1 to 10000 (0 was accepted before), and its destination is checked before any transaction is sent. The destination must be an unlocked or Raydium bucket of the same Genesis account. A destination that does not exist yet only gives a warning.
- `mplx genesis create`, `mplx genesis finalize`, `mplx genesis bucket add-launch-pool`, `add-presale` and `add-unlocked`, and the same steps in the wizard, now report success only once the transaction is confirmed. Before, a transaction that expired or failed on-chain could be reported as successful. Other commands, such as `mplx genesis deposit` and `mplx genesis claim`, do not check this yet.
- The manual wizard in `mplx genesis create --wizard` now asks which unlocked bucket receives each sale bucket's proceeds, and sets it. It does not let you finish with a launch pool or presale but no unlocked bucket.
- `mplx config` now shows the value the CLI uses for every key. A built-in default is marked `(default)`, and a key with no value reads `not set` instead of `undefined`. With no config file it prints the same list. It used to print only the "Config file not found" line.

### Added
- `mplx genesis bucket set-behaviors`: sets or replaces the end behaviors of an existing launch pool or presale bucket before the launch is finalized. Use it to repair a launch that cannot be finalized.
- `--failureReallocation` on `mplx genesis bucket add-launch-pool`. You can pass it more than once.
- When a bucket is created but setting its end behaviors fails, the command prints the `set-behaviors` command to retry. It repeats your `--config`, `--keypair`, `--payer` and `--rpc` flags. An RPC URL that may contain an API key is replaced with `<YOUR_RPC_URL>`.
- `mplx genesis finalize` and the wizard explain why the Genesis program refused to finalize because of end behaviors (errors 269 and 277 to 280).

### Fixed
- The manual wizard in `mplx genesis create --wizard` no longer creates launches that cannot be finalized because no end behaviors were set.
- When a launch pool is created but its optional settings fail, the wizard keeps track of the pool, lists the missing settings and warns before finalizing.

### Documentation
- The Bubblegum guides now use `mplx config` commands that exist, and no longer list Triton as a DAS provider.

## [0.5.3] - 2026-12-22

### Fixed
- With an asset-signer wallet active, `mplx agents set-agent-token` used to fail with a signature verification error and now sets the agent token. Its help text named `config wallets add` flags that do not exist and now shows `mplx config wallets add my-agent --asset <ASSET>`. An agent whose identity is still an older 40-byte V1 account cannot be linked yet. The program upgrades that account first, and that upgrade fails on devnet and mainnet with "Failed to reallocate account data".

## [0.5.2] - 2026-12-18

### Changed
- `mplx genesis launch create`, `mplx genesis launch register` and `mplx genesis claim-creator-rewards` now call `https://api.metaplex.com` on devnet as well as mainnet. The Genesis API serves both networks from that host, and each request names its network. `https://api.metaplex.dev` is being retired, so remove it from any `--apiUrl` you pass.

## [0.5.1] - 2026-12-16

### Removed
- Agent token launches from `mplx genesis launch create`. The Genesis API has refused them since 2026-12-14. If you pass `--agentAsset` or `--agentSetToken`, the command now stops with a message before any upload, network call or transaction. Both flags are hidden from help. The launch wizard, which `mplx genesis create --wizard` also uses, no longer asks about agents. `mplx genesis launch register` still accepts an agent in its launch config.

## [0.5.0] - 2026-10-21

### Changed
- **BREAKING: `mplx bg nft create`**: the metadata-file flag is now `--offchain <path>` (was `--json <path>`), matching `core asset create`, `core collection create` and `tm create`. `--json` is now the standard machine-readable output flag on this command, so `--json ./metadata.json` fails with a hint to use `--offchain`.

### Added
- `--json` output on `mplx config get`, `mplx toolbox template program` and `mplx toolbox template website`, so every command supports `--json`. A unit test now enforces this.

## [Unreleased] - Core Candy Machine Implementation

### Added
- **Candy Machine Commands**: New `cm` command group for creating and managing MPL Core Candy Machines
  - `mplx cm create` - Create candy machines with multiple modes:
    - `--wizard` - Interactive wizard for guided candy machine creation
    - `--template` - Generate candy machine template directory
    - Direct creation from existing configuration
  - `mplx cm upload` - Upload candy machine assets to decentralized storage
  - `mplx cm insert` - Insert items into existing candy machines
  - `mplx cm validate` - Validate asset cache and uploads
- **Template Commands**: New `toolbox template` commands for downloading project templates
  - `mplx toolbox template program` - Download Solana program templates (Shank)
  - `mplx toolbox template website` - Download website templates (Next.js with Tailwind/ShadCN)

### Enhanced
- **Interactive Wizard**: Comprehensive candy machine creation wizard with:
  - Asset discovery and validation
  - Collection configuration (create new or use existing)
  - Guard and group setup for minting rules
  - Progress tracking for uploads and transactions
  - Detailed completion summary
- **Asset Management**: Improved asset handling with:
  - Batch upload support for images and metadata
  - Asset cache management for efficient re-uploads
  - Validation of asset integrity and completeness
- **Configuration System**: Enhanced candy machine configuration with:
  - JSON-based configuration files (`cm-config.json`)
  - Guard configuration support (SOL payments, allowlists, etc.)
  - Group-based minting phases
  - Collection integration

### Technical Improvements
- **Transaction Handling**: Improved transaction building and confirmation for candy machine operations
- **Error Handling**: Enhanced error messages and validation throughout candy machine workflow
- **Testing**: Comprehensive test suite for candy machine functionality including:
  - Unit tests for candy machine creation
  - Integration tests for full lifecycle (create, upload, insert)
  - Test helpers for common operations

### Documentation
- **Candy Machine Guide**: Complete documentation covering:
  - Directory structure and asset organization
  - Wizard and manual workflow options
  - Guard and group configuration examples
  - Best practices and troubleshooting
- **Template System**: Quick-start templates for Solana development:
  - Program templates for building on-chain logic
  - Website templates for frontend development

### Dependencies
- Updated to `@metaplex-foundation/mpl-core-candy-machine` v0.3.0
- Enhanced UMI integration for candy machine operations
- Improved file upload handling with progress indicators

---

## [0.0.6] - 2024-01-XX

### Added
- Initial CLI structure and core functionality
- Asset and collection management commands
- Toolbox commands for SOL and token operations
- Configuration management system
- Interactive wizards for various operations

### Changed
- Refactored command structure for better organization
- Improved error handling and user feedback
- Enhanced documentation and examples

### Fixed
- Various bug fixes and typo corrections
- Improved RPC chain detection and explorer URL generation 