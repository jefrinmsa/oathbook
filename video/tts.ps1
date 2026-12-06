# Scratch narration for timing only: one WAV per scene with Windows TTS (Zira), then prints each duration.
param([int]$Rate = 1)
Add-Type -AssemblyName System.Speech
$vo = Get-Content -Raw -Path "voiceover.json" | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path "out/vo" | Out-Null
foreach ($s in $vo.scenes) {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $synth.SelectVoice('Microsoft Zira Desktop')
  $synth.Rate = $Rate
  $path = (Resolve-Path "out/vo").Path + "\" + $s.id + ".wav"
  $synth.SetOutputToWaveFile($path)
  $synth.Speak($s.text)
  $synth.Dispose()
  $bytes = (Get-Item $path).Length
  $secs = [math]::Round(($bytes - 44) / (22050 * 2), 2)
  Write-Output ("{0,-8} {1,6} s  {2} words" -f $s.id, $secs, ($s.text -split '\s+').Count)
}
