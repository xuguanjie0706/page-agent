# Agent 兼容性自愈 SDK 验证指南

本指南将指导你如何验证 `@page-agent/compat-sdk` 的各项功能，确保其能够正确拦截失败操作并进行自愈。

## 1. 快速逻辑验证 (本地 Node.js)

你可以直接通过 Node.js 运行项目中的逻辑验证脚本。该脚本模拟了 Element UI 的典型 DOM 结构，验证指纹提取算法是否能正确剔除干扰类名（状态类、业务类）。

**执行命令：**
```bash
node packages/compat-sdk/src/verify-logic.cjs
```

**预期输出：**
- 成功识别并剥离 `el-` 前缀。
- `triggerSemanticClasses` 应仅包含 `['select', 'select__wrapper']`。
- 输出 `✅ Fingerprint Extraction Logic Verified`。

---

## 2. 浏览器端手动验证 (业务集成测试)

如果你已经将 SDK 引入了业务代码，可以通过以下步骤进行手动验证。

### 2.1 启用调试日志
在浏览器控制台中运行以下命令，以观察 PageAgent 的内部 DOM 提取过程：
```javascript
window.__PAGE_AGENT_DEBUG__ = true;
```

### 2.2 验证 Proxy 拦截
1. 初始化 PageAgent 并调用 `AgentEnhancer.enhance(agent)`。
2. 手动构造一个失败场景。例如，找到一个 `el-select` 组件，并尝试用 `agent.pageController.clickElement(index)` 去点击一个本该报错（如 `not interactable`）的内部元素。
3. **观察控制台输出**：
   - 你应该能看到 `[CompatSDK] Action clickElement failed. Starting healing flow...`。
   - 如果此时屏幕上有可见的下拉浮层，SDK 会输出 `[CompatSDK] Extracting fingerprint...`。

---

## 3. 模拟自愈策略 (无中心服务时)

在中心服务器部署完成前，你可以通过手动注入内存缓存来验证 Executor 的自愈能力。

**验证脚本示例：**
```javascript
import { PageAgent } from 'page-agent'
import { AgentEnhancer, StrategyManager } from '@page-agent/compat-sdk'

const agent = new PageAgent({ ... });
AgentEnhancer.enhance(agent);

// 1. 预设一个模拟策略 (针对你的 el-select 指纹)
const mockStrategy = {
  id: "manual_test_select",
  matcher: {
    triggerClassNames: ["select"],
    dropdownSelector: ".el-select-dropdown",
    failedAction: "clickElement"
  },
  steps: [
    { action: "click", target: { type: "index", value: "{{triggerIndex}}" } },
    { action: "waitForVisible", target: { type: "selector", value: ".el-select-dropdown" } },
    { action: "clickByText", target: { type: "selector", value: ".el-select-dropdown__item" }, text: "{{expectedText}}" }
  ]
};

// 2. 执行任务
await agent.execute('选择城市为上海');
```

---

## 4. 关键验证点清单 (Checklist)

| 验证项 | 预期行为 | 状态 |
| :--- | :--- | :--- |
| **指纹稳定性** | 在同一个 Select 组件的不同数据下，生成的 Fingerprint Hash 必须一致。 | [ ] |
| **浮层探测** | 当组件展开时，`Detector.waitForVisible` 能够准确捕获到 body 下动态生成的浮层。 | [ ] |
| **变量注入** | `Executor` 能正确将 `{{triggerIndex}}` 替换为原始操作的目标索引。 | [ ] |
| **LLM 兜底生成** | 在没有预设策略时，端侧 LLM 能返回合法的 JSON 动作序列。 | [ ] |
| **静默异步上报** | 即使 `reportUrl` 出错或 404，也不应打断正常的 Agent 任务执行。 | [ ] |

---

## 常见问题排查

- **Q: 为什么指纹是 `unknown:xxxx`？**
  - **A**: 可能是环境中没有 `window.Vue` 或 `data-reactroot`。SDK 会降级为 `unknown` 命名空间，指纹依然有效，只是隔离级别较低。
  
- **Q: 为什么无法拦截？**
  - **A**: 确保 `AgentEnhancer.enhance(agent)` 在 `agent.execute` 之前被调用。你可以通过查看 `agent.pageController` 是否是一个 `Proxy` 对象来确认。
