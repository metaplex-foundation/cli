import { Command, Flags } from '@oclif/core'
import { DEFAULT_CONFIG, getConfigRows, getDefaultConfigPath, readConfig } from '../../lib/Context.js'
import { existsSync } from 'fs'
import ansis from 'ansis'

export default class Config extends Command {
  static override description = 'Show the current config'

  static override examples = ['<%= config.bin %> <%= command.id %>']

  static override flags = {
    config: Flags.file({ char: 'c', description: 'path to config file. Default is ~/.config/mplx/config.json' }),
  }

  public async run(): Promise<void> {
    const { flags } = await this.parse(Config)
    const path = flags.config ?? getDefaultConfigPath()

    const rows = getConfigRows(readConfig(path), DEFAULT_CONFIG)
    if (!existsSync(path)) {
      this.log(ansis.yellow(`Config file not found at: ${path}, using defaults`))
    } else {
      this.log(ansis.green(`Found config at: ${ansis.bold(path)}`))
    }

    this.log('')

    // prints the config and expands [object Object] while adding some defining colors

    rows.forEach(({ key, source, value }) => {
      const marker = source === 'default' ? ansis.dim(' (default)') : ''
      if (typeof value === 'object' && value !== null) {
        this.log(ansis.cyan(`${key}:`) + marker)
        Object.entries(value).forEach(([k, v]) => {
          const formattedValue = typeof v === 'string' ?
            ansis.green(`"${v}"`) :
            ansis.yellow(JSON.stringify(v))
          this.log(`  ${ansis.dim(k)}: ${formattedValue}`)
        })
      } else {
        const formattedValue = source === 'unset' ?
          ansis.gray('not set') :
          ansis.green(value)
        this.log(`${ansis.cyan(key)}: ${formattedValue}${marker}`)
      }

      this.log('')
    })
  }
}
