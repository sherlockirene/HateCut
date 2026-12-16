"""Append verified bytes to the approved public non-latest resource release."""
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import os

import ci_arm_release as github

REPO = 'sherlockirene/HateCut'
REPO_ID = 1498136827
TAG = 'dependencies'
TITLE = 'HateCut 构建与模型依赖'
DOWNLOAD = f'https://github.com/{REPO}/releases/download/{TAG}'
BODY = ('此处是 HateCut 构建及模型依赖，不是安装包。普通用户请只下载应用版的 DMG。\n\n'
        '附件按版本、架构及用途命名；已发布的附件不覆盖。媒体组件归档附原许可；'
        '对应源代码、构建配方、校验和与原始出处另附。'
        '参考模型目录仅用于原模型协议允许的参考和学习。'
        '应用直接从经过验证的公开来源获取依赖。\n')


def matches(row, name, data):
    return (row.get('name') == name and row.get('state') == 'uploaded'
            and row.get('size') == len(data) and row.get('digest') == 'sha256:'+github.sha(data))


def publish(commit, files, authorize):
    env=os.environ
    github.require(env.get('GITHUB_ACTIONS')=='true' and env.get('GITHUB_REPOSITORY')==REPO
                   and env.get('GITHUB_REPOSITORY_ID')==str(REPO_ID),
                   'sole authorized public dependencies repository')
    github.require(re.fullmatch('[0-9a-f]{40}',commit)
                   and files and all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,99}',name) for name in files),
                   'bounded named dependencies only')
    listed=[r for page in github.gh('/releases?per_page=100',pages=True) for r in page
            if r['tag_name']==TAG]
    github.require(len(listed)<=1,'unique dependencies release')
    authorize()
    if listed:
        row=listed[0]
        github.require(row['prerelease'] is True and row['name']==TITLE,'approved dependency release metadata')
    else:
        row=github.gh('/releases','POST',dict(tag_name=TAG,target_commitish=commit,name=TITLE,body=BODY,
                                             draft=True,prerelease=True,make_latest='false'))
    endpoint=f'/releases/{row["id"]}'
    draft=github.gh(endpoint)
    github.require(draft['tag_name']==TAG and draft['prerelease'] is True,'same dependency release')
    assets={r['name']:r for r in draft['assets']}
    for name,data in files.items():
        github.require(name not in assets or matches(assets[name],name,data),
                       'existing dependency bytes are immutable: '+name)
    with TemporaryDirectory(dir=env['RUNNER_TEMP']) as temp:
        for name,data in sorted(files.items()):
            if name not in assets:
                path=Path(temp)/name
                path.write_bytes(data)
                subprocess.run(['gh','release','upload',TAG,'--repo',REPO,str(path)],check=True)
    authorize()
    state=github.gh(endpoint)
    github.require(state['tag_name']==TAG and state['prerelease'] is True,'same dependency release after uploading')
    after={r['name']:r for r in state['assets']}
    github.require(all(name in after and all(after[name][k]==row[k] for k in ('id','size','digest'))
                       for name,row in assets.items()), 'preserve every existing dependency')
    github.require(all(matches(after.get(name,{}),name,data) for name,data in files.items()), 'verified appended bytes')
    if state['draft']:
        state=github.gh(endpoint,'PATCH',dict(draft=False,prerelease=True,make_latest='false'))
    github.require(state['tag_name']==TAG and state['prerelease'] is True and not state['draft'],
                   'public non-latest dependencies only')
    print(state['html_url'],flush=True)
