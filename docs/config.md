# Configuration Commands

The `config` commands allow you to manage your CLI configuration settings, including RPC endpoints, wallet settings, and explorer preferences. These settings determine how the CLI interacts with the Solana network and displays information.

## Command Structure

```bash
mplx config                               # view the configuration
mplx config get <key>                     # read one value
mplx config set <key> <value>             # change one value
mplx config <topic> <command> [arguments] # manage rpcs, wallets, explorer or storage
```

`<key>` is one of `rpcUrl`, `commitment`, `payer` or `keypair`.

## Available Commands

### General Configuration

```bash
# View current configuration
mplx config
```

### RPC Management

```bash
# Save an RPC endpoint under a name
mplx config rpcs add <name> <url>
  Example: mplx config rpcs add helius "https://devnet.helius-rpc.com/?api-key=<key>"

# Make a saved RPC active
mplx config rpcs set <name>
  Example: mplx config rpcs set helius

# Choose from your saved RPCs (interactive)
mplx config rpcs set
  # Opens interactive prompt to select from available RPCs

# List all saved RPCs
mplx config rpcs list
```

As a one-off shortcut, you can set the active endpoint by URL without saving it under a name:

```bash
mplx config set rpcUrl <url>
```

### Wallet Management

```bash
# Add a new wallet
mplx config wallets add <name> <path>
  Example: mplx config wallets add dev1 ~/.config/solana/dev1.json

# List all configured wallets
mplx config wallets list

# Set active wallet by name
mplx config wallets set <name>
  Example: mplx config wallets set dev1

# Set active wallet (interactive)
mplx config wallets set
  # Opens interactive prompt to select from available wallets

# Use a keypair file without adding it as a wallet
mplx config set keypair <path>
```

`config set keypair` does not switch identity while an asset-signer wallet is active: later commands keep using the asset-signer wallet. To switch to a keypair, add it as a wallet and make it active:

```bash
mplx config wallets add <name> <path>   # skip if it is already saved
mplx config wallets set <name>
```

To use a keypair for one command only, pass `--keypair <path>` to that command.

### Explorer Configuration

```bash
# Set preferred explorer (interactive)
mplx config explorer set
  # Opens interactive prompt: Solana Explorer, Solscan or Solana FM

# View current explorer setting (shown with the rest of the configuration)
mplx config
```

## Configuration File

The CLI configuration is stored in `~/.config/mplx/config.json` with the following structure:

```json
{
  "keypair": "/home/user/.config/solana/dev1.json",
  "rpcUrl": "https://api.devnet.solana.com",
  "explorer": "solscan",
  "wallets": [
    {
      "name": "dev1",
      "address": "FZp4xyJxaJT3EtMHLxLF1QEKVqrqT5okPwt1F9ZK6TGf",
      "path": "/home/user/.config/solana/dev1.json"
    },
    {
      "name": "dev2",
      "address": "BKWPSxcQZ1RxQZdEpVfycwsQQpdGwZdx5SJYZHGqE7s5",
      "path": "/home/user/.config/solana/dev2.json"
    }
  ],
  "rpcs": [
    {
      "name": "helius",
      "endpoint": "https://devnet.helius-rpc.com/?api-key=<key>"
    },
    {
      "name": "devnet",
      "endpoint": "https://api.devnet.solana.com"
    }
  ]
}
```

## Interactive Features

The CLI provides wizard-based configuration for easier setup:

### RPC Selection
```bash
$ mplx config rpcs set

? Select an RPC endpoint
❯ helius
  devnet

↑↓ navigate • ⏎ select
```

### Wallet Selection
```bash
$ mplx config wallets set

? Select a wallet
❯ dev1
  dev2

↑↓ navigate • ⏎ select
```

## Best Practices

1. Use descriptive names for RPCs and wallets
2. Keep sensitive information (API keys, keypairs) secure
3. Regularly verify RPC endpoint connectivity
4. Use different wallets for development and production
5. Back up your configuration file

## Error Handling

The CLI provides clear error messages for common issues:
- Invalid file paths
- Unreachable RPC endpoints
- Missing configuration files
- Invalid wallet formats
- Permission issues

