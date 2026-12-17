import React from 'react';
import { ClipboardCheck, Settings2, CheckSquare } from 'lucide-react';

export function OcsDesktopGuide() {
  const steps = [
    {
      num: '1',
      icon: Settings2,
      title: '打开 OCS 桌面版题库配置弹窗',
      body: '进入「软件设置」左侧的「脚本配置」，在「OCS脚本配置」面板中点击题库配置按钮，打开「题库配置填写/修改区」弹窗。',
      chip: '脚本配置 > 题库配置填写/修改区',
    },
    {
      num: '2',
      icon: ClipboardCheck,
      title: '粘贴配置或直接读取剪贴板',
      body: '先在上方点击「一键复制 OCS 配置」，再回到 OCS 弹窗粘贴至文本框。如网页/客户端限制 Ctrl+V，可直接点击弹窗内蓝色「读取剪贴板」按钮并同意权限。',
      chip: '支持点击「读取剪贴板」一键填入',
    },
    {
      num: '3',
      icon: CheckSquare,
      title: '确认「解析器: 默认」并保存',
      body: '检查弹窗左下角「解析器」下拉选项保持为「默认」，点击右下角「保存配置」。后续刷课答题时，请求将实时出现在「实时工作台」。',
      chip: '解析器: 默认 > 保存配置',
    },
  ];

  return (
    <section className="bg-surface border border-hairline rounded-[10px] p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-4 border-b border-hairline-subtle">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">粘贴到 OCS 桌面版步骤</h2>
          <p className="mt-0.5 text-[13px] text-ink-secondary">
            对照 OCS 桌面版 3.14+ 的「题库配置填写/修改区」界面，按以下顺序完成接入。
          </p>
        </div>
        <span className="text-[12px] text-ink-secondary bg-well border border-hairline-subtle rounded-[4px] px-2 py-0.5">
          兼容「解析器: 默认」标准 JSON 数组格式
        </span>
      </div>

      <ol className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
        {steps.map((step) => {
          const Icon = step.icon;
          return (
            <li
              key={step.num}
              className="flex flex-col justify-between p-4 rounded-[8px] bg-canvas border border-hairline-subtle"
            >
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="h-6 w-6 rounded-[5px] bg-cobalt text-white font-mono text-[12px] font-semibold inline-flex items-center justify-center shrink-0 tnum">
                    {step.num}
                  </span>
                  <Icon className="h-4 w-4 text-ink-secondary shrink-0" aria-hidden="true" />
                  <h3 className="text-[13.5px] font-semibold text-ink leading-5">{step.title}</h3>
                </div>
                <p className="mt-2.5 text-[12.5px] text-ink-secondary leading-[1.6]">
                  {step.body}
                </p>
              </div>
              <div className="mt-3 pt-2.5 border-t border-hairline-subtle">
                <span className="text-[12px] font-medium text-cobalt">{step.chip}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
