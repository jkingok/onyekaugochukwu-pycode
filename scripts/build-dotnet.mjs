// Builds the C# engine (dotnet/CSharpCode.Engine.csproj) for the browser and
// copies its files into vendor/dotnet/, where the Vite build picks them up.
// Then builds the XAML preview (xaml/XamlPreview.csproj, OpenSilver) into vendor/xaml/.
// Needs the .NET 10 SDK (https://dotnet.microsoft.com/download).
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const out = 'vendor/dotnet-publish';
const dest = 'vendor/dotnet';
const dotnet = process.env.DOTNET ?? 'dotnet';

try {
  execFileSync(dotnet, ['--version'], { stdio: 'ignore' });
} catch {
  console.error('build-dotnet: the .NET 10 SDK is needed. Install it from https://dotnet.microsoft.com/download');
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
execFileSync(dotnet, ['publish', 'dotnet/CSharpCode.Engine.csproj', '-c', 'Release', '-o', out, '-nologo'], {
  stdio: 'inherit',
  env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
});

const framework = join(out, 'wwwroot', '_framework');
if (!existsSync(join(framework, 'dotnet.js'))) throw new Error(`build-dotnet: ${framework}/dotnet.js missing after publish`);
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
let bytes = 0;
const files = readdirSync(framework).filter((f) => statSync(join(framework, f)).isFile());
for (const f of files) {
  cpSync(join(framework, f), join(dest, f));
  bytes += statSync(join(framework, f)).size;
}
console.log(`build-dotnet: ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB, in ${dest}/`);

// The XAML preview: a separate OpenSilver app, served as is at xaml/ by the hosted build.
const xamlOut = 'vendor/xaml-publish';
rmSync(xamlOut, { recursive: true, force: true });
execFileSync(dotnet, ['publish', 'xaml/XamlPreview.csproj', '-c', 'Release', '-o', xamlOut, '-nologo'], {
  stdio: 'inherit',
  env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
});
rmSync('vendor/xaml', { recursive: true, force: true });
cpSync(join(xamlOut, 'wwwroot'), 'vendor/xaml', { recursive: true });
console.log('build-dotnet: XAML preview in vendor/xaml/');
