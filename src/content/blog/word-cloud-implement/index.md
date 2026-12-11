---
title: 'React搓一个简单的词云组件'
pubDate: 2025-12-06
author: 'M1saK1'
category: 'frontend'
description: '不使用 d3 实现一个简单的无碰撞词云'
cover: ./cover.jpg
tags: ['frontend', 'Web Development']
---

起因是在杭电助手接了一个学校图书馆的活，做一个图书馆借阅数据的年度总结的前端，其中有一个需求是要有一个词云，展示用户这年阅读的关键词。嘛没做过这种需求...遂借助互联网神力发现可以使用`d3.js`中的`d3-cloud`来实现，甚至 react 还有个别人写好的库`react-wordcloud`，赶紧塞到我的项目中。
结果打包的时候尴尬了，d3 疑似有点重了，依赖打包后有点大，cicd 过不了(其实可以拆一下 bundle 但我当时忘了)。悲愤之下决定自己搓一个，反正感觉也算不难，分享一下心得。

## 设计思路

词云的目标是在不依赖 d3 的情况下，让词条位置恰当，之间不碰撞，词条的大小适中，随权重变化，并且适配移动端（~~在此基础上做得炫酷一点~~）

## 词条处理

### 旋转包围盒

如何让词条位置在合适的位置？这里我给每个词条都定义了一个外接的矩形，用于判定其占位，是否碰撞等等。

矩形是根据宽度、高度、旋转角来计算的，代码如下：

```typescript
const BOUND_PADDING = 8;
const getRotatedBounds = (
  x: number,
  y: number,
  width: number,
  height: number,
  rotate: number,
): Bounds => {
  const radians = (rotate * Math.PI) / 180; // 角度转弧度
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const centerX = x + width / 2; // 以词的中心为参考
  const centerY = y + height / 2;
  // 旋转矩形的轴对齐包围盒尺寸（加绝对值避免负数）
  const rotatedWidth = Math.abs(width * cos) + Math.abs(height * sin);
  const rotatedHeight = Math.abs(width * sin) + Math.abs(height * cos);
  // 生成带 padding 的最小外接矩形，后续用它来做碰撞检测
  return {
    minX: centerX - rotatedWidth / 2 - BOUND_PADDING,
    maxX: centerX + rotatedWidth / 2 + BOUND_PADDING,
    minY: centerY - rotatedHeight / 2 - BOUND_PADDING,
    maxY: centerY + rotatedHeight / 2 + BOUND_PADDING,
  };
};
```

### AABB 碰撞检测

判定矩形是否相撞，这里使用了 AABB 算法。

关于碰撞检测的算法，这个视频比较短小精悍 <https://youtu.be/59BTXB-kFNs>，~~这种碰撞算法在游戏中使用的很多啊，我也想做游戏了~~

代码如下，还是挺简单的：）

```typescript
const intersects = (a: Placement, b: Placement) => {
  // AABB 判定：只要两个包围盒在任一轴上不分离，就视为相交
  return !(
    a.bounds.maxX < b.bounds.minX || // A 在 B 左侧且不重叠
    a.bounds.minX > b.bounds.maxX || // A 在 B 右侧且不重叠
    a.bounds.maxY < b.bounds.minY || // A 在 B 上方且不重叠
    a.bounds.minY > b.bounds.maxY    // A 在 B 下方且不重叠
  );
};
```

### 权重映射字号

词条的大小是随着权重而改变的。这里问了一下 AI 有没有什么更好的方法，代码如下：

```typescript
const mapFontSize = (
  value: number,
  min: number,
  max: number,
  minFont: number,
  maxFont: number,
) => {
  if (max === min) return (minFont + maxFont) / 2; // 防止除以 0，统一给中间值
  return minFont + ((value - min) / (max - min)) * (maxFont - minFont); // 线性映射权重到字号
};
```

预先定义好 `minFont` 和 `maxFont` 防止过大或过小，也能根据屏幕的大小来适配字体大小。先把权重压成 0-1 的比例 `(value - min) / (max - min)`，再线性插值到 `[minFont, maxFont]` 区间里；极端情况下如果 `max === min`（所有权重都一样），直接取字号区间的中间值，避免除以 0。

## 词云构造

词条已经处理好了，如何排列词条构成词云呢？思路如下：

先把词条按权重从大到小排好，排完后头尾直接就是最大和最小权重，再定一下屏幕相关的基础参数：

```typescript
const sorted = [...words].sort((a, b) => b.value - a.value); // 排序，先放大的词
const max = sorted[0].value;
const min = sorted[sorted.length - 1].value;
const isCompact = size.width < 640; // 判断小屏
const minFont = isCompact ? 14 : 20; // 最小的字
const maxFont = isCompact ? 36 : 60; // 最大的字
const centerX = size.width / 2; // 容器横轴中心
const centerY = isCompact ? size.height * 0.5 : size.height * 0.38; // 容器纵轴中心
```

然后用复用的离屏 `canvas` 测量文字宽高，交替横竖螺旋向外试探，直到放进容器且不碰撞。起始角度用黄金角按索引算出来，不在 `useMemo` 里调 `Math.random()`，这样窗口微调或 StrictMode 重复渲染时布局不会乱跳：

```typescript
const GOLDEN_ANGLE = 2.399963229728653;

sorted.forEach((word, index) => {
  const fontSize = mapFontSize(word.value, min, max, minFont, maxFont);
  ctx.font = `600 ${fontSize}px 'Inter', 'PingFang SC', 'Microsoft YaHei', sans-serif`;
  const metrics = ctx.measureText(word.text);
  const textWidth = metrics.width;
  const measuredHeight =
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
  const textHeight = measuredHeight || fontSize;

  const isVertical = index % 2 === 1; // 交替
  const rotate = isVertical ? -90 : 0; // 横着还是竖着，这是一个问题

  let angle = (index * GOLDEN_ANGLE) % (Math.PI * 2); // 确定性起始角度
  let radius = 0;
  let attempts = 0; // 塞不下时退出，防止无限循环

  while (attempts < MAX_ATTEMPTS) {
    const x = centerX + radius * Math.cos(angle) - textWidth / 2;
    const y = centerY + radius * Math.sin(angle) - textHeight / 2;
    const bounds = getRotatedBounds(x, y, textWidth, textHeight, rotate); // 计算词条包围盒
    const candidate: Placement = {
      ...word,
      fontSize,
      x,
      y,
      rotate,
      width: textWidth,
      height: textHeight,
      bounds,
    };

    const fitsInside =
      bounds.minX >= 0 &&
      bounds.minY >= 0 &&
      bounds.maxX <= size.width &&
      bounds.maxY <= size.height;

    if (
      fitsInside &&
      !placed.some((existing) => intersects(existing, candidate))
    ) {
      placed.push(candidate);
      break;
    }

    angle += ANGLE_STEP; // 继续沿螺旋前进
    radius += RADIUS_STEP * ANGLE_STEP;
    attempts += 1;
  }
});
```

> 这里的 `ctx` 通过 `useRef` 复用同一个离屏 `canvas` 的 2D 上下文，不用每次重算都 `createElement('canvas')`。渲染 `<span>` 时把测出来的 `width`、`height` 和 `lineHeight: 1` 也一并写上，这样 DOM 盒子和旋转中心才能跟碰撞盒对得上。

这样一个基本的词云就完成了。

## 交互优化

### 淡入动画

一开始顺手拿 GSAP 写了个淡入，回头一想为了省打包体积把 d3 都砍了，只为了一个 0.6s 的 `opacity: 0 → 1` 再引整个 GSAP 有点抽象，直接纯 CSS 几行搞定：

```css
.keyword-cloud {
  position: relative;
  animation: word-cloud-fade-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes word-cloud-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
```

### 响应式尺寸监听

需要监控容器尺寸来调整词云的参数，这里使用 `useLayoutEffect` 配合 `ResizeObserver` 获取容器宽高。因为螺旋碰撞计算量不小，加个简单的防抖（首次测量直接生效，后续拖拽缩放延迟 150ms），避免拖动窗口时每帧都在重算：

```typescript
useLayoutEffect(() => {
  const container = containerRef.current;
  if (!container) return;

  let timer: number | undefined;
  const updateSize = (width: number, height: number) => {
    const nextWidth = Math.round(width);
    const nextHeight = Math.round(height);
    setSize((prev) =>
      prev.width === nextWidth && prev.height === nextHeight
        ? prev
        : { width: nextWidth, height: nextHeight },
    );
  };

  let initialized = false;
  const observer = new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry) return;
    const { width, height } = entry.contentRect;
    if (!initialized) {
      initialized = true;
      updateSize(width, height);
      return;
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => updateSize(width, height), 150);
  });

  observer.observe(container);
  return () => {
    window.clearTimeout(timer);
    observer.disconnect();
  };
}, []);
```

## 完整代码

<details>
<summary>Code</summary>

```typescript
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

interface WordDatum {
  text: string;
  value: number;
  color: string;
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface Placement extends WordDatum {
  fontSize: number;
  x: number;
  y: number;
  rotate: number;
  width: number;
  height: number;
  bounds: Bounds;
}

interface WordCloudProps {
  words: WordDatum[];
}

const ANGLE_STEP = 0.45; // 每次沿螺旋前进的角度步进（弧度）
const RADIUS_STEP = 4; // 每次迭代半径增量，用于向外扩散
const MAX_ATTEMPTS = 1200; // 单词寻找位置的最大尝试次数，防止无限循环
const BOUND_PADDING = 8; // 旋转包围盒的额外留白，避免边缘贴得过紧
const GOLDEN_ANGLE = 2.399963229728653; // 黄金角，提供均匀且确定的起始角度

const mapFontSize = (
  value: number,
  min: number,
  max: number,
  minFont: number,
  maxFont: number,
) => {
  if (max === min) return (minFont + maxFont) / 2; // 防止除以 0，统一给中间值
  return minFont + ((value - min) / (max - min)) * (maxFont - minFont); // 线性映射权重到字号
};

const getRotatedBounds = (
  x: number,
  y: number,
  width: number,
  height: number,
  rotate: number,
): Bounds => {
  const radians = (rotate * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const rotatedWidth = Math.abs(width * cos) + Math.abs(height * sin);
  const rotatedHeight = Math.abs(width * sin) + Math.abs(height * cos);
  return {
    minX: centerX - rotatedWidth / 2 - BOUND_PADDING,
    maxX: centerX + rotatedWidth / 2 + BOUND_PADDING,
    minY: centerY - rotatedHeight / 2 - BOUND_PADDING,
    maxY: centerY + rotatedHeight / 2 + BOUND_PADDING,
  };
};

const intersects = (a: Placement, b: Placement) => {
  // 简单的轴对齐包围盒碰撞检测
  return !(
    a.bounds.maxX < b.bounds.minX ||
    a.bounds.minX > b.bounds.maxX ||
    a.bounds.maxY < b.bounds.minY ||
    a.bounds.minY > b.bounds.maxY
  );
};

const WordCloud = ({ words }: WordCloudProps) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measureCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let timer: number | undefined;
    const updateSize = (width: number, height: number) => {
      const nextWidth = Math.round(width);
      const nextHeight = Math.round(height);
      setSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };

    let initialized = false;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (!initialized) {
        initialized = true;
        updateSize(width, height);
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => updateSize(width, height), 150);
    });

    observer.observe(container);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  const placements = useMemo(() => {
    if (!words.length || size.width === 0 || size.height === 0) return [];

    if (!measureCtxRef.current) {
      measureCtxRef.current = document.createElement('canvas').getContext('2d');
    }
    const ctx = measureCtxRef.current;
    if (!ctx) return [];

    const sorted = [...words].sort((a, b) => b.value - a.value); // 权重从大到小排，先放大的
    const max = sorted[0].value;
    const min = sorted[sorted.length - 1].value;
    const placed: Placement[] = [];
    const isCompact = size.width < 640; // 小屏降低字号
    const minFont = isCompact ? 14 : 20;
    const maxFont = isCompact ? 36 : 60;
    const centerX = size.width / 2;
    const centerY = isCompact ? size.height * 0.5 : size.height * 0.38; // 稍偏上让词云更稳

    sorted.forEach((word, index) => {
      const fontSize = mapFontSize(word.value, min, max, minFont, maxFont);
      ctx.font = `600 ${fontSize}px 'Inter', 'PingFang SC', 'Microsoft YaHei', sans-serif`;
      const metrics = ctx.measureText(word.text); // canvas 测量文本宽高
      const textWidth = metrics.width;
      const measuredHeight =
        metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
      const textHeight = measuredHeight || fontSize;
      const isVertical = index % 2 === 1; // 交替竖排/横排
      const rotate = isVertical ? -90 : 0;
      let angle = (index * GOLDEN_ANGLE) % (Math.PI * 2); // 确定性起始角度
      let radius = 0; // 从中心向外螺旋
      let attempts = 0;

      while (attempts < MAX_ATTEMPTS) {
        const x = centerX + radius * Math.cos(angle) - textWidth / 2;
        const y = centerY + radius * Math.sin(angle) - textHeight / 2;
        const bounds = getRotatedBounds(x, y, textWidth, textHeight, rotate);
        const candidate: Placement = {
          ...word,
          fontSize,
          x,
          y,
          rotate,
          width: textWidth,
          height: textHeight,
          bounds,
        };
        const fitsInside =
          bounds.minX >= 0 &&
          bounds.minY >= 0 &&
          bounds.maxX <= size.width &&
          bounds.maxY <= size.height;

        if (
          fitsInside &&
          !placed.some((existing) => intersects(existing, candidate))
        ) {
          placed.push(candidate);
          break;
        }
        angle += ANGLE_STEP; // 继续沿螺旋前进
        radius += RADIUS_STEP * ANGLE_STEP;
        attempts += 1;
      }
    });

    return placed;
  }, [words, size.height, size.width]);

  return (
    <div ref={containerRef} className='keyword-cloud' style={{ position: 'relative' }}>
      {placements.length === 0 && (
        <p className='text-sm text-neutral-500'>暂无关键词</p>
      )}
      {placements.map(({ text, fontSize, x, y, width, height, rotate, color }, index) => (
        <span
          key={`${text}-${index}`}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width,
            height,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            lineHeight: 1,
            transform: `translate(${x}px, ${y}px) rotate(${rotate}deg)`,
            transformOrigin: 'center',
            fontSize,
            color,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
          }}
        >
          {text}
        </span>
      ))}
    </div>
  );
};

export default WordCloud;
```

</details>

第一次写这种讲解代码思路的文档，如有错误或表述不恰当的地方请务必指正，感谢
