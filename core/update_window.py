"""Windows Forms surface hosted on a dedicated STA, independent of installation I/O."""

WINDOW_SCRIPT = r'''
$drawWindow = {
 param($ui,$cfg,$PreviewImage,$PreviewScale)
 $ErrorActionPreference='Stop'
 try {
  function Color($key,$default) {
   $value=$cfg.theme.$key; if(-not $value){$value=$default}
   return [Drawing.ColorTranslator]::FromHtml($value)
  }
  $form=New-Object Windows.Forms.Form
  [Windows.Forms.Application]::EnableVisualStyles()
  $form.Text='DeepSeek Cowork · 应用更新'; $form.StartPosition='CenterScreen'
  $form.MaximizeBox=$false; $form.MinimizeBox=$true
  $form.AutoScaleMode='Dpi'
  $family=if($cfg.theme.font){$cfg.theme.font}else{'Microsoft YaHei UI'}
  $size=if($cfg.theme.font_size){[float]$cfg.theme.font_size*.75}else{10}
  $form.Font=New-Object Drawing.Font($family,$size)
  $form.BackColor=Color 'bg' '#ffffff'; $form.ForeColor=Color 'text' '#303030'
  $form.ClientSize=New-Object Drawing.Size(480,210); $form.MinimumSize=New-Object Drawing.Size(420,245)
  $layout=New-Object Windows.Forms.TableLayoutPanel
  $layout.Dock='Fill'; $layout.AutoScroll=$true; $layout.ColumnCount=1
  $layout.Padding=New-Object Windows.Forms.Padding(20,16,20,12)
  $layout.ColumnStyles.Add((New-Object Windows.Forms.ColumnStyle([Windows.Forms.SizeType]::Percent,100))) | Out-Null
  $form.Controls.Add($layout)
  function Label($content) {
   $label=New-Object Windows.Forms.Label
   $label.AutoSize=$true; $label.Text=$content; $label.Dock='Fill'
   $label.Margin=New-Object Windows.Forms.Padding(0,0,0,6)
   $layout.Controls.Add($label); return $label
  }
  $title=Label ('正在更新至 '+$cfg.version)
  $title.Font=New-Object Drawing.Font($family,14,[Drawing.FontStyle]::Bold)
  $subtitle=Label '更新完成后会自动打开 Cowork，无需再次双击应用图标。'
  $status=Label '更新窗口已就绪，正在等待旧版退出'
  $progress=New-Object Windows.Forms.ProgressBar
  $progress.Dock='Top'; $progress.Height=8; $progress.Style='Marquee'
  $layout.Controls.Add($progress)
  $buttons=New-Object Windows.Forms.TableLayoutPanel
  $buttons.ColumnCount=3; $buttons.AutoSize=$true; $buttons.Dock='Fill'
  $buttons.ColumnStyles.Add((New-Object Windows.Forms.ColumnStyle([Windows.Forms.SizeType]::Percent,100))) | Out-Null
  $layout.Controls.Add($buttons)
  function Button($name) {
   $button=New-Object Windows.Forms.Button; $button.AutoSize=$true; $button.Text=$name
   $button.FlatStyle='Flat'; $button.BackColor=$form.BackColor; $button.ForeColor=$form.ForeColor
   $buttons.Controls.Add($button); return $button
  }
  $details=Button '查看详情'; $details.FlatAppearance.BorderSize=0; $details.Anchor='Left'
  $finish=Button '结束更新'; $finish.Enabled=$false; $finish.Anchor='Right'
  $retry=Button '恢复原版本'; $retry.Visible=$false; $retry.Anchor='Right'
  $logBox=New-Object Windows.Forms.TextBox
  $logBox.Multiline=$true; $logBox.ReadOnly=$true; $logBox.ScrollBars='Vertical'
  $logBox.BackColor=$form.BackColor; $logBox.ForeColor=$form.ForeColor
  $logBox.Dock='Fill'; $logBox.Height=150; $logBox.Visible=$false; $layout.Controls.Add($logBox)
  $details.Add_Click({
   $logBox.Visible=-not $logBox.Visible
   $form.Height+=if($logBox.Visible){164}else{-164}
   $details.Text=if($logBox.Visible){'收起详情'}else{'查看详情'}
  })
  $finish.Add_Click({$form.Close()})
  $retry.Add_Click({if($ui.action){$ui.command=$ui.action; $ui.action=''; $ui.canClose=$false; $retry.Enabled=$false}})
  $form.Add_FormClosing({param($sender,$event)
   if(-not $ui.stop -and -not $ui.canClose){$event.Cancel=$true}
  })
  $form.Add_Shown({$null=$form.BeginInvoke([Action]{
   if(-not [CoworkLocks]::IsWindowVisible($form.Handle)){[void][CoworkLocks]::ShowWindow($form.Handle,5)}
   $form.Refresh()
   if([CoworkLocks]::IsWindowVisible($form.Handle)){$ui.visible=$true}
   else{$ui.error='更新窗口未能显示，请在旧版重试。'}
  })})
  $form.Add_Resize({foreach($label in @($title,$subtitle,$status)){$label.MaximumSize=New-Object Drawing.Size([Math]::Max(180,$form.ClientSize.Width-50),0)}})
  $root=$ui.root
  $context=New-Object Windows.Forms.ApplicationContext
  $form.Add_FormClosed({$ui.closed=$true;$context.ExitThread()})
  $elapsed=[Diagnostics.Stopwatch]::StartNew()
  $timer=New-Object Windows.Forms.Timer; $timer.Interval=150
  $timer.Add_Tick({
   try {
    if($ui.stop){$timer.Stop();$context.ExitThread();return}
    if($ui.show -and -not $form.Visible){$elapsed.Restart();$form.Show()}
    if($form.Visible -and $ui.wake -and $ui.wake.WaitOne(0)){
     $form.WindowState='Normal'; $form.Activate()
     if(-not [CoworkLocks]::SetForegroundWindow($form.Handle)){[void][CoworkLocks]::FlashWindow($form.Handle,$true)}
    }
    $snapshot=$ui.progress
    if($snapshot) {
     $pending=(-not $ui.canClose -and ([DateTime]::UtcNow-$snapshot.time).TotalSeconds -ge 60)
     $message=if($pending){'暂未收到新的更新进度 · '+$snapshot.message}else{$snapshot.message}
     $status.Text=if($ui.canClose){$message}else{$message+'   已用时 '+$elapsed.Elapsed.ToString('hh\:mm\:ss')}
     if($snapshot.percent -lt 0 -and -not $pending -and -not $ui.canClose){$progress.Style='Marquee'}
     else{$progress.Style='Continuous';$progress.Value=[Math]::Max(0,[Math]::Min(100,$snapshot.percent))}
    }
    if($form.Visible -and $script:closeEnabled -ne $ui.canClose){
     [CoworkLocks]::SetCloseEnabled($form.Handle,$ui.canClose);$script:closeEnabled=$ui.canClose
    }
    $script:busy=-not $ui.canClose
    $finish.Enabled=$ui.canClose; $retry.Visible=[bool]$ui.action; $retry.Enabled=$retry.Visible
    if($ui.action){$retry.Text=$ui.action}
    if($ui.heading){$title.Text=$ui.heading}
    if($ui.subtitle){$subtitle.Text=$ui.subtitle}
    $line=''
    while($ui.logs.TryDequeue([ref]$line)){
     if($logBox.TextLength -gt 24000){$logBox.Text=$logBox.Text.Substring(12000)}
     $logBox.AppendText($line+[Environment]::NewLine)
    }
    if($PreviewImage -and $form.Visible){
     $form.Scale((New-Object Drawing.SizeF($PreviewScale,$PreviewScale)))
     $form.PerformLayout()
     $bitmap=New-Object Drawing.Bitmap($form.Width,$form.Height)
     try{$form.DrawToBitmap($bitmap,(New-Object Drawing.Rectangle(0,0,$form.Width,$form.Height)));$bitmap.Save($PreviewImage)}
     finally{$bitmap.Dispose()}
     $context.ExitThread();$timer.Stop()
    }
   } catch {$ui.error=$_.ToString();$context.ExitThread();$timer.Stop()}
  })
  if($PreviewImage){$form.Opacity=0;$form.ShowInTaskbar=$false}
  $timer.Start();$ui.initialized=$true
  [Windows.Forms.Application]::Run($context)
 } catch {$ui.error=$_.ToString();throw}
 finally {if($timer){$timer.Dispose()};if($form){$form.Dispose()};if($context){$context.Dispose()}}
}
$ui=[Hashtable]::Synchronized(@{initialized=$false; visible=$false; show=$false; stop=$false; closed=$false;
 canClose=$false; action=''; command=''; root=$root; logs=(New-Object 'Collections.Concurrent.ConcurrentQueue[string]')})
if(-not $Headless) {
 $windowSpace=[RunspaceFactory]::CreateRunspace()
 $windowSpace.ApartmentState='STA';$windowSpace.ThreadOptions='ReuseThread';$windowSpace.Open()
 $windowShell=[PowerShell]::Create();$windowShell.Runspace=$windowSpace
 $null=$windowShell.AddScript($drawWindow.ToString()).AddArgument($ui).AddArgument($cfg).AddArgument($PreviewImage).AddArgument($PreviewScale)
 $windowJob=$windowShell.BeginInvoke()
 while(-not $ui.initialized -and -not $windowJob.IsCompleted){Start-Sleep -Milliseconds 30}
 if($ui.error -or $windowJob.IsCompleted){throw ('更新窗口启动失败：'+$ui.error)}
}
if($PreviewImage) {
 $ui.show=$true; Status '更新窗口已就绪，正在等待旧版退出'
 $null=$windowShell.EndInvoke($windowJob)
 if($ui.error){throw $ui.error}; exit 0
}
'''
