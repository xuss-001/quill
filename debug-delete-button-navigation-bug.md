# Debug Session: delete-button-navigation-bug

**Status**: [OPEN]
**Date**: 2026-06-18
**Description**: 点击文件列表页的删除按钮时，页面直接跳转到文件详情页，删除操作未执行。

## Hypotheses

1. **CSS 布局覆盖假设**：Link 元素通过 CSS（高度、负 margin、绝对定位等）实际覆盖了删除按钮区域，点击按钮时实际上点在了 Link 上。
2. **事件委托假设**：Next.js Link 组件或其他库使用事件委托，在 document/更高层级捕获点击事件，导致即使按钮不在 Link 内部也会触发导航。
3. **事件捕获阶段假设**：导航事件在捕获阶段（capture phase）触发，stopPropagation 只阻止了冒泡阶段。
4. **按钮渲染异常假设**：Button 组件实际渲染成其他元素（如 a 标签），或有意外的 DOM 结构。
5. **Mutation 副作用假设**：deleteFile mutation 执行时有副作用导致页面跳转。

## Evidence Log

_Pre-fix logs go here._

## Analysis

_Analysis of hypotheses based on evidence._

## Fix Attempt 1: z-index 层级提升

**假设**: 链接元素通过伪元素（::before/::after）或其他方式扩大了点击区域，覆盖了整个卡片，导致删除按钮无法接收点击事件。

**修复方案**:
- 给底部信息栏 div 添加 `relative z-10`，提升其层级
- 删除按钮已有 `stopPropagation` 和 `preventDefault`

**修改文件**:
- `src/components/Dashboard.tsx`: 底部信息栏 div 添加 `relative z-10` 类

## Verification

_Post-fix verification results._
