param([Parameter(Mandatory=$true)][string]$EncodedRequest)
$ErrorActionPreference='Stop'
# No pathname unlink: pin ancestors and delete the verified open file identity.
if($EncodedRequest.Length -gt 32768){throw 'RETENTION_REQUEST_LIMIT'}
$request=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($EncodedRequest))|ConvertFrom-Json
if($request.schemaVersion -ne 1 -or $request.sha256 -notmatch '^[a-f0-9]{64}$' -or $request.fileId -notmatch '^\d+:\d+$' -or $request.bytes -lt 80 -or $request.bytes -gt 68719476736){throw 'RETENTION_REQUEST_INVALID'}
$root=[IO.Path]::GetFullPath([string]$request.root).TrimEnd('\')
$file=[IO.Path]::GetFullPath([string]$request.file)
if($root -notmatch '^[A-Za-z]:\\' -or !$file.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($file) -notmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.vix$'){throw 'RETENTION_PATH_INVALID'}
& (Join-Path $PSScriptRoot 'Use-ReleaseStorage.ps1') -ProjectRoot $root
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
public static class VInternExportRemoval {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle file,out Info info);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle file,int kind,ref Disposition value,uint size);
  [StructLayout(LayoutKind.Sequential)] struct Info {
    public uint Attributes,CreateLow,CreateHigh,AccessLow,AccessHigh,WriteLow,WriteHigh,Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
  }
  [StructLayout(LayoutKind.Sequential)] struct Disposition { public int DeleteFile; }
  static SafeFileHandle Open(string path,uint access,uint share,uint flags) {
    var h=CreateFile(path,access,share,IntPtr.Zero,3,flags,IntPtr.Zero);
    if(h.IsInvalid) { h.Dispose(); throw new Win32Exception(Marshal.GetLastWin32Error()); } return h;
  }
  static Info Inspect(SafeFileHandle h,bool directory) {
    Info v;if(!GetFileInformationByHandle(h,out v))throw new Win32Exception(Marshal.GetLastWin32Error());
    if((v.Attributes&0x400)!=0||((v.Attributes&0x10)!=0)!=directory)throw new IOException("RETENTION_REPARSE_OR_TYPE");return v;
  }
  public static void Remove(string file,long bytes,string expected,string fileId) {
    var held=new List<SafeFileHandle>();
    try {
      // Pin from the volume root down so no ancestor can be renamed or redirected.
      var chain=new List<string>();for(var d=Path.GetDirectoryName(file);;d=Path.GetDirectoryName(d)) {
        chain.Add(d);if(d==Path.GetPathRoot(d))break;
      }
      chain.Reverse();foreach(var d in chain) {
        var h=Open(d,0,3,0x02200000);held.Add(h);Inspect(h,true);
      }
      // GENERIC_READ|DELETE, exclusive sharing: an in-use file is never retired.
      using(var h=Open(file,0x80010000,0,0x00200000)) {
        var info=Inspect(h,false);
        string actualId=info.Volume.ToString()+":"+(((ulong)info.IndexHigh<<32)|info.IndexLow).ToString();
        if(actualId!=fileId)throw new IOException("RETENTION_IDENTITY_CHANGED");
        if(info.Links!=1)throw new IOException("RETENTION_HARDLINK");
        if((((long)info.SizeHigh<<32)|info.SizeLow)!=bytes)throw new IOException("RETENTION_FILE_CHANGED");
        using(var stream=new FileStream(h,FileAccess.Read,65536,false)) {
          var header=new byte[64];if(stream.Read(header,0,64)!=64||System.Text.Encoding.ASCII.GetString(header,0,4)!="VIX1")throw new IOException("RETENTION_FORMAT");
          stream.Position=0;string actual;
          using(var sha=SHA256.Create())actual=BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
          if(actual!=expected)throw new IOException("RETENTION_FILE_CHANGED");
          var value=new Disposition{DeleteFile=1};
          if(!SetFileInformationByHandle(h,4,ref value,(uint)Marshal.SizeOf(typeof(Disposition))))throw new Win32Exception(Marshal.GetLastWin32Error());
        }
      }
    } finally {for(int i=held.Count-1;i>=0;i--)held[i].Dispose();}
  }
}
'@
[VInternExportRemoval]::Remove($file,[long]$request.bytes,[string]$request.sha256,[string]$request.fileId)
@{schemaVersion=1;status='DELETED';sha256=[string]$request.sha256;bytes=[long]$request.bytes;fileId=[string]$request.fileId;actorSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Compress
